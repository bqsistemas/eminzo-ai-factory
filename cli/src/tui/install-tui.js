// `eminzo install` on a terminal: the full-screen installer (ADR 0004). The decision to use it, the data it shows, and the loop that
// connects keys (state.js), frames (render.js) and the terminal (terminal.js) to the real install. Everything it needs from the
// outside (the base install, the tools, the plan) comes in as `deps`, so a test drives the whole loop with fake streams.
import { installHeader, install as installBase, planInstall } from '../install.js';
import { TOOL_SIZES, installTool, loadManifest, toolStatus } from '../tools.js';
import { closingText, clean, render } from './render.js';
import { openTerminal } from './terminal.js';
import { initialState, reduce, selectedTools, update } from './state.js';

/** True only on a real terminal that can take over the screen, and when nobody asked for a specific install. */
export function shouldUseTui({ stdin, stdout, env, interactive }) {
  if (!interactive || !stdin?.isTTY || !stdout?.isTTY) return false;
  if (env.CI) return false;
  if (!env.TERM || env.TERM === 'dumb') return false;
  return true;
}

const TOOLS = {
  codegraph: { label: 'CodeGraph', desc: 'Maps the structure of your code, so agents read less and find more. Off until you enable it.', size: TOOL_SIZES.codegraph },
  engram: { label: 'Engram', desc: 'Persistent memory across agent sessions, kept on this machine. Off until you enable it.', size: TOOL_SIZES.engram },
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

function describePlan(plan) {
  const n = (a) => plan.filter((s) => s.action === a).length;
  const write = n('create') + n('update') + n('overwrite');
  const parts = [write ? `${write} file(s) to write` : 'files are up to date'];
  if (n('skip')) parts.push(`${n('skip')} skipped (changed by you; --force overwrites)`);
  return parts.join(', ');
}

/** @returns {Promise<number>} the exit status */
export function runInstallTui({ stdin, stdout, stderr = process.stderr, proc = process, env = process.env, version, dist, home, mcp = true, force = false, deps = {} }) {
  const d = { planInstall, installBase, toolStatus, installTool, render, manifest: loadManifest(), ...deps };
  const header = installHeader({ version, mcp });
  const bullets = header.split('\n').filter((l) => l.startsWith('  - ')).map((l) => l.slice(4));
  let plan = [];
  try { plan = d.planInstall({ dist, home, force }); } catch { /* shown as unknown; the install itself reports the real error */ }
  const names = Object.keys(TOOLS).filter((n) => Object.hasOwn(d.manifest, n));
  let state = initialState({
    version,
    mcp,
    welcome: { bullets, plan: describePlan(plan) },
    tools: names.map((n) => ({ tool: n, ...TOOLS[n], status: statusText(n, { toolStatus: d.toolStatus, manifest: d.manifest, home }), checked: true })),
  });

  const color = !env.NO_COLOR;
  const truecolor = /truecolor|24bit/i.test(env.COLORTERM ?? '');

  return new Promise((resolve) => {
    let ticker = null;
    let finished = false;
    let aborted = false;
    let term;
    try {
      term = openTerminal({
      stdin, stdout, proc,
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
      term.draw(d.render(state, { cols, rows, color, truecolor }), rows);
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
        const code = d.installBase({ dist, version, home, env, force, mcp, out: { write: (s) => { log += s; } } });
        const skipped = log.split('\n').filter((l) => l.startsWith('skip ')).length;
        // Same as the text install: a skipped file is exit status 1, shown as a warning.
        step('base', code ? 'warn' : 'done', code ? `${skipped} file(s) skipped (eminzo install --force overwrites them)` : 'installed');
      } catch (err) {
        step('base', 'failed', err.message);
      }
      for (const name of chosen) {
        if (aborted) return;
        const { version: pinned } = d.manifest[name];
        step(name, 'running', `${pinned}: starting`);
        try {
          const res = await d.installTool(name, { home, env, manifest: d.manifest, onPhase: (ph) => step(name, 'running', `${pinned}: ${PHASES[ph] ?? ph}`) });
          step(name, 'done', `${pinned} ${res.outcome === 'present' ? 'already installed' : 'installed'}`);
        } catch (err) {
          step(name, 'failed', err.message);
        }
      }
      if (aborted) return;
      clearInterval(ticker);
      dispatch(() => update(state, { type: 'finished' }));
    }

    safeDraw();
  });
}
