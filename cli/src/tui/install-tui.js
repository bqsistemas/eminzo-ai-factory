// `eminzo install` on a terminal: the full-screen installer (ADR 0004). The decision to use it, the data it shows, and the loop that
// connects keys (state.js), frames (render.js) and the terminal (terminal.js) to the real install. Everything it needs from the
// outside (the base install, the tools, the plan) comes in as `deps`, so a test drives the whole loop with fake streams.
import { install as installBase, pathStep, planInstall } from '../install.js';
import { binOnPath, detectShell, rcTargets } from '../path-setup.js';
import { RUNTIME_IDS } from '../runtimes.js';
import { TOOL_SWITCHES, homeChoices, writeSwitches } from '../capabilities.js';
import { TOOL_SIZES, installTool, loadManifest, toolStatus } from '../tools.js';
import { detectEnvironment, filesSummary } from './detect.js';
import { cleanupImages, imageProtocol, placeImage } from './images.js';
import { closingText, clean, layout, loadMark } from './render.js';
import { openTerminal } from './terminal.js';
import { initialState, reduce, selectedRuntimes, selectedTools, update } from './state.js';

/** True only on a real terminal that can take over the screen, and when nobody asked for a specific install. */
export function shouldUseTui({ stdin, stdout, env, interactive }) {
  if (!interactive || !stdin?.isTTY || !stdout?.isTTY) return false;
  if (env.CI) return false;
  if (!env.TERM || env.TERM === 'dumb') return false;
  return true;
}

const TOOLS = {
  codegraph: { label: 'CodeGraph', desc: 'Agents query a map of your code instead of reading files one by one: fewer tokens, faster specs and reviews. Builds a local index per repository; nothing leaves your machine.', size: TOOL_SIZES.codegraph },
  engram: { label: 'Engram', desc: 'Agents start each job with what earlier jobs in this repository learned: decisions, clarifications, lessons. Stored only on this machine.', size: TOOL_SIZES.engram },
};

const PHASES = { download: 'downloading', verify: 'verifying the checksum', unpack: 'unpacking', npm: 'installing packages (npm ci)' };

function statusText(name, { toolStatus: status, manifest, home }) {
  try {
    const s = status(name, { home, manifest });
    if (s.installed && s.ok) return `installed v${s.version}`;
    if (s.installed) return `broken (${s.problem ?? 'will be repaired'})`;
    return 'not installed';
  } catch {
    return 'not installed';
  }
}

/** @returns {Promise<number>} the exit status */
export function runInstallTui({ stdin, stdout, stderr = process.stderr, proc = process, env = process.env, version, dist, home, mcp = true, force = false, path = null, selfInstall = true, deps = {} }) {
  const d = { planInstall, installBase, pathStep, toolStatus, installTool, layout, detect: detectEnvironment, mark: loadMark, manifest: loadManifest(), writeSwitches, homeChoices, ...deps };
  if (deps.render) d.layout = (state, options) => ({ text: deps.render(state, options), logo: null });
  // What the install would do per runtime, to show what is new and what is already there.
  const files = {};
  for (const id of RUNTIME_IDS) {
    try { files[id] = filesSummary(d.planInstall({ dist, home, force, runtimes: [id] })); } catch { /* shown as unknown; the install itself reports the real error */ }
  }
  // The Review step offers to put ~/.eminzo/bin on the PATH, in the rc file of the person's shell.
  const shell = detectShell(env);
  const rcFiles = rcTargets({ shell, home, env }).map((f) => (f.startsWith(`${home}/`) ? `~/${f.slice(home.length + 1)}` : f));
  const names = Object.keys(TOOLS).filter((n) => Object.hasOwn(d.manifest, n));
  // Both capabilities start checked (a re-run starts from what ~/.eminzo/config.json says): the person unchecks what they do not want.
  const before = d.homeChoices(home);
  let state = initialState({
    version,
    mcp,
    welcome: { files },
    // --no-path ('skip') hides the offer; --path ('add') checks it, even when the folder is already on the PATH.
    path: path === 'skip' ? null : { shell, files: rcFiles, onPath: binOnPath(home, env), ...(path === 'add' ? { checked: true } : {}) },
    tools: names.map((n) => ({ tool: n, ...TOOLS[n], status: statusText(n, { toolStatus: d.toolStatus, manifest: d.manifest, home }), checked: before[n] !== false })),
  });

  const color = !env.NO_COLOR;
  const truecolor = /truecolor|24bit/i.test(env.COLORTERM ?? '');
  const protocol = imageProtocol(env);
  let png = null;
  if (protocol) { try { png = d.mark(); } catch { /* no image file: the text logo is used */ } }
  let imageShown = false;

  return new Promise((resolve) => {
    let ticker = null;
    let finished = false;
    let aborted = false;
    let term;
    try {
      term = openTerminal({
      stdin, stdout, proc, cleanup: protocol ? cleanupImages(protocol) : '',
      onKey: (k) => dispatch(() => reduce(state, k)),
      onResize: () => safeDraw(),
      onSignal: (code) => finish(code),
      onFatal: (err) => { stderr.write(`error: ${clean(err?.message ?? err)}\n`); finish(1); },
      });
    } catch (err) {
      stderr.write(`error: ${clean(err?.message ?? err)}\n`);
      resolve(1);
      return;
    }

    const draw = () => {
      if (finished) return;
      const { cols, rows } = term.size();
      const { text, logo } = d.layout(state, { cols, rows, color, truecolor, logoMode: png ? 'image' : 'text' });
      // Kitty keeps images until told to delete them; iTerm2 images go when text is drawn over them.
      const before = imageShown && protocol === 'kitty' ? cleanupImages(protocol) : '';
      const image = png && logo ? placeImage(protocol, png, logo) : '';
      imageShown = Boolean(image);
      term.draw(text, rows, { before, after: image });
    };
    /** A drawing that throws closes the terminal and ends the run: it never leaves the screen taken over. */
    function safeDraw() {
      try { draw(); } catch (err) {
        stderr.write(`error: ${clean(err?.message ?? err)}\n`);
        finish(1);
      }
    }

    function finish(code) {
      if (finished) return;
      finished = true;
      aborted = true;
      clearInterval(ticker);
      term.close();
      const after = state.screen === 'summary' ? closingText(state) : state.exit?.cancelled && code === 1 ? 'eminzo install: cancelled; nothing was changed\n' : '';
      if (after) stdout.write(after);
      resolve(code);
    }

    function dispatch(next) {
      if (finished) return;
      let before = state;
      try {
        state = next();
        draw();
      } catch (err) {
        stderr.write(`error: ${clean(err?.message ?? err)}\n`);
        finish(1);
        return;
      }
      if (state.exit) { finish(state.exit.code); return; }
      if (before.screen !== 'progress' && state.screen === 'progress') start();
    }

    const step = (id, status, note) => dispatch(() => update(state, { type: 'step', id, status, note }));

    async function start() {
      ticker = setInterval(() => dispatch(() => update(state, { type: 'tick' })), 100);
      ticker.unref?.();
      const chosen = selectedTools(state);
      step('base', 'running', 'writing files');
      try {
        let log = '';
        const code = d.installBase({ dist, version, home, env, force, mcp, selfInstall, runtimes: selectedRuntimes(state), out: { write: (s) => { log += s; } } });
        const skipped = log.split('\n').filter((l) => l.startsWith('skip ')).length;
        // Same as the text install: a skipped file is exit status 1, shown as a warning.
        step('base', code ? 'warn' : 'done', code ? `${skipped} file(s) skipped (eminzo install --force overwrites them)` : 'installed');
      } catch (err) {
        step('base', 'failed', err.message);
      }
      if (state.path?.checked) {
        step('path', 'running', 'writing the PATH block');
        try {
          let log = '';
          d.pathStep({ home, env, mode: 'add', dryRun: false, out: { write: (s) => { log += s; } } });
          const left = log.includes('skip PATH') || log.includes('warning:');
          step('path', left ? 'warn' : 'done', left ? 'the shell file was left as it is; run eminzo install --path in a terminal for the reason' : state.path.files.join(', '));
        } catch (err) {
          step('path', 'failed', err.message);
        }
      }
      const worked = {};
      for (const name of chosen) {
        if (aborted) return;
        const { version: pinned } = d.manifest[name];
        step(name, 'running', `${pinned}: starting`);
        try {
          const res = await d.installTool(name, { home, env, manifest: d.manifest, onPhase: (ph) => step(name, 'running', `${pinned}: ${PHASES[ph] ?? ph}`) });
          worked[name] = true;
          step(name, 'done', `${pinned} ${res.outcome === 'present' ? 'already installed' : 'installed'}`);
        } catch (err) {
          step(name, 'failed', err.message);
        }
      }
      if (aborted) return;
      // What was installed is turned on, what was left unchecked is turned off; a tool that failed keeps what the file said.
      step('config', 'running', 'writing ~/.eminzo/config.json');
      try {
        const switches = {};
        for (const item of state.items) {
          const key = TOOL_SWITCHES[item.tool];
          if (!key) continue;
          if (!item.checked) switches[key] = false;
          else if (worked[item.tool]) switches[key] = true;
        }
        const res = d.writeSwitches(home, switches);
        const on = Object.entries(switches).filter(([, v]) => v).map(([k]) => k);
        if (res.action === 'refuse') step('config', 'warn', 'left as it is (not valid JSON); eminzo capabilities on|off changes it after you fix the file');
        else step('config', 'done', on.length ? `on: ${on.join(', ')}` : 'both off');
      } catch (err) {
        step('config', 'failed', err.message);
      }
      clearInterval(ticker);
      dispatch(() => update(state, { type: 'finished' }));
    }

    safeDraw();
    // The environment check runs after the first frame: the screen is up at once and fills in as probes answer.
    const show = (found) => dispatch(() => update(state, { type: 'env', env: found }));
    Promise.resolve().then(() => d.detect({ home, env, onUpdate: show })).then(show, () => {});
  });
}
