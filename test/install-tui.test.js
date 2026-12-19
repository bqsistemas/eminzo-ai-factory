// The installer TUI (ADR 0004): pure state and render, terminal restore, and the choice between it and the text install.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { main } from '../cli/src/main.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';
import { NO_RUNTIME, initialState, reduce, selectedRuntimes, selectedTools, update } from '../cli/src/tui/state.js';
import { closingText, layout, render } from '../cli/src/tui/render.js';
import { runInstallTui, shouldUseTui } from '../cli/src/tui/install-tui.js';
import { installTool } from '../cli/src/tools.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const logo = JSON.parse(readFileSync(join(repo, 'cli/assets/brand/logo.json'), 'utf8'));
const ESC = '\u001b';
const strip = (s) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const key = (name, extra = {}) => ({ name, ctrl: false, ...extra });
const press = (state, ...names) => names.reduce((s, n) => reduce(s, typeof n === 'string' ? key(n) : n), state);

const ENV = {
  runtimes: { claude: { found: true, version: '2.1.4' }, codex: { found: true, version: null } },
  git: { found: true, version: '2.50.1' },
  gh: { found: true, signedIn: true },
  node: { version: '22.14.0', ok: true },
};
const envWith = (patch) => ({ ...ENV, ...patch });
const catalog = (mcp = true, env = ENV) => ({
  version: '9.9.9',
  welcome: { files: { claude: { write: 3, skipped: 0 }, codex: { write: 2, skipped: 0 } } },
  mcp,
  env,
  tools: [
    { tool: 'codegraph', label: 'CodeGraph', desc: 'Maps your code', size: '~300 MB', status: 'not installed' },
    { tool: 'engram', label: 'Engram', desc: 'Remembers across sessions', size: '~8 MB', status: 'installed v3.8.0' },
  ],
});
const fresh = (mcp = true, env = ENV) => initialState(catalog(mcp, env));
/** Welcome -> Runtimes -> Tools -> Review. */
const toReview = (s = fresh()) => press(s, 'return', 'return', 'return');

// ---------- reducer ----------

test('defaults: detected runtimes are checked, not-found ones are not, and both tools are checked', () => {
  const s = fresh();
  assert.deepEqual(s.runtimes.map((r) => [r.id, r.checked]), [['claude', true], ['codex', true]]);
  assert.deepEqual(selectedRuntimes(s), ['claude', 'codex']);
  const onlyClaude = fresh(true, envWith({ runtimes: { claude: { found: true, version: '2' }, codex: { found: false, version: null } } }));
  assert.deepEqual(selectedRuntimes(onlyClaude), ['claude']);
  assert.equal(onlyClaude.runtimes[1].found, false);
  assert.deepEqual(selectedTools(fresh()), ['codegraph', 'engram'], 'CodeGraph and Engram start checked, the installed one too');
  assert.ok(fresh().items.every((i) => i.checked === true));
  assert.deepEqual(selectedRuntimes(initialState({ ...catalog(), env: null })), [], 'until the environment answers nothing is checked');
});

test('the environment arriving later checks the detected runtimes, unless the person already chose', () => {
  let s = initialState({ ...catalog(), env: null });
  s = update(s, { type: 'env', env: ENV });
  assert.deepEqual(selectedRuntimes(s), ['claude', 'codex']);
  let chosen = press(initialState({ ...catalog(), env: null }), 'return', 'space');
  chosen = update(chosen, { type: 'env', env: ENV });
  assert.deepEqual(selectedRuntimes(chosen), ['claude'], 'the choice made before the answer is kept (codex was left unchecked, claude toggled on)');
});

test('welcome: enter goes to the runtimes, q / esc / ctrl-c leave without installing', () => {
  assert.equal(fresh().screen, 'welcome');
  assert.equal(press(fresh(), 'return').screen, 'runtimes');
  for (const k of [key('q'), key('escape'), key('c', { ctrl: true })]) {
    const s = reduce(fresh(), k);
    assert.equal(s.exit.cancelled, true);
    assert.equal(s.exit.code, k.ctrl ? 130 : 1);
  }
  assert.equal(press(fresh(), 'x', 'down').screen, 'welcome');
});

test('runtimes: move, toggle, and at least one runtime is required to continue', () => {
  let s = press(fresh(), 'return');
  assert.equal(s.screen, 'runtimes');
  s = press(s, 'down', 'space');
  assert.deepEqual(selectedRuntimes(s), ['claude']);
  s = press(s, 'up', 'space');
  assert.deepEqual(selectedRuntimes(s), []);
  const blocked = press(s, 'return');
  assert.equal(blocked.screen, 'runtimes', 'enter with nothing selected does not advance');
  assert.equal(blocked.error, NO_RUNTIME);
  const cleared = press(blocked, 'space');
  assert.equal(cleared.error, null, 'choosing clears the message');
  assert.equal(press(cleared, 'return').screen, 'tools');
  assert.equal(press(s, 'down', 'down', 'down').cursor, 1, 'the cursor clamps');
});

test('runtimes: a not-found runtime can still be selected (with a warning on screen)', () => {
  const s = press(fresh(true, envWith({ runtimes: { claude: { found: true, version: '2' }, codex: { found: false, version: null } } })), 'return', 'down', 'space');
  assert.deepEqual(selectedRuntimes(s), ['claude', 'codex']);
});

test('tools: arrows and j/k move and clamp, space toggles, enter reviews, b goes back; everything cancels', () => {
  let s = press(fresh(), 'return', 'return');
  assert.equal(s.screen, 'tools');
  s = press(s, 'up');
  assert.equal(s.cursor, 0);
  s = press(s, 'down', 'down', 'j');
  assert.equal(s.cursor, 1);
  s = press(s, 'space');
  assert.deepEqual(selectedTools(s), ['codegraph']);
  s = press(s, 'k', 'space');
  assert.deepEqual(selectedTools(s), []);
  s = press(s, 'space');
  assert.deepEqual(selectedTools(s), ['codegraph']);
  assert.equal(press(s, 'b').screen, 'runtimes');
  assert.equal(press(s, 'backspace').screen, 'runtimes');
  assert.equal(press(s, 'return').screen, 'review');
  assert.equal(reduce(s, key('escape')).exit.cancelled, true);
  assert.equal(reduce(s, key('q')).exit.code, 1);
});

test('review: enter installs with the chosen runtimes and tools; b goes back; with no tools the base is the only row', () => {
  let s = press(toReview(), 'b');
  assert.equal(s.screen, 'tools');
  s = press(s, 'space', 'return', 'return');
  assert.equal(s.screen, 'progress');
  assert.deepEqual(s.rows.map((r) => r.id), ['base', 'engram', 'config'], 'unchecking CodeGraph leaves only Engram');
  const none = press(toReview(press(fresh(), 'return', 'return', 'space', 'down', 'space', 'return')), 'return');
  assert.deepEqual(none.rows.map((r) => r.id), ['base', 'config']);
  assert.equal(press(fresh(false), 'return', 'return', 'return', 'return').rows[0].label, 'Skills and agents');
  assert.deepEqual(press(toReview(), 'return').rows.map((r) => r.id), ['base', 'codegraph', 'engram', 'config'], 'by default both tools install');
  assert.equal(none.rows[0].label, 'Skills, agents and MCP server');
  assert.equal(reduce(toReview(), key('q')).exit.cancelled, true);
});

test('progress and summary: events update the rows; any key leaves; the exit status is 1 when something failed', () => {
  let s = press(toReview(press(fresh(), 'return', 'return', 'return')), 'return');
  assert.equal(s.screen, 'progress');
  assert.deepEqual(s.rows.map((r) => r.id), ['base', 'codegraph', 'engram', 'config']);
  s = update(s, { type: 'step', id: 'base', status: 'running', note: 'writing files' });
  assert.equal(s.rows[0].state, 'running');
  s = update(s, { type: 'step', id: 'base', status: 'done', note: '12 files' });
  s = update(s, { type: 'step', id: 'codegraph', status: 'done', note: 'installed' });
  s = update(s, { type: 'step', id: 'engram', status: 'failed', note: 'checksum mismatch' });
  s = update(s, { type: 'tick' });
  assert.equal(s.tick, 1);
  assert.equal(reduce(s, key('q')).exit, null, 'keys do nothing while installing, except ctrl-c');
  assert.equal(reduce(s, key('c', { ctrl: true })).exit.code, 130);
  s = update(s, { type: 'finished' });
  assert.equal(s.screen, 'summary');
  assert.equal(reduce(s, key('a')).exit.code, 1);
  const ok = update(update(press(toReview(), 'return'), { type: 'step', id: 'base', status: 'done', note: '' }), { type: 'finished' });
  assert.equal(reduce(ok, key('x')).exit.code, 0);
});

// ---------- render ----------

const frameAt = (state, cols, rows, color = false) => render(state, { cols, rows, color, logo });
const widthOf = (line) => [...strip(line)].length;

function screens() {
  const welcome = fresh();
  const runtimes = press(welcome, 'return');
  const tools = press(runtimes, 'return');
  const review = press(tools, 'return');
  const progress = update(press(review, 'return'), { type: 'step', id: 'base', status: 'running', note: 'writing' });
  const summary = update(update(update(progress, { type: 'step', id: 'base', status: 'done', note: '12 files' }), { type: 'step', id: 'codegraph', status: 'failed', note: 'x'.repeat(200) }), { type: 'finished' });
  const failing = update(press(toReview(press(fresh(), 'return', 'return', 'return')), 'return'), { type: 'step', id: 'codegraph', status: 'failed', note: 'x'.repeat(200) });
  return { welcome, runtimes, tools, review, progress, summary: update(failing, { type: 'finished' }), summaryOk: summary };
}

test('render: every screen fits 80, 120 and 160 columns, and NO_COLOR (color false) has no escape codes at all', () => {
  for (const [name, s] of Object.entries(screens())) {
    for (const [cols, rows] of [[80, 24], [120, 36], [160, 40], [60, 18], [200, 50], [100, 30]]) {
      const text = frameAt(s, cols, rows);
      assert.ok(!text.includes(ESC), `${name} ${cols}x${rows}: no escape codes`);
      const lines = text.split('\n');
      assert.ok(lines.length <= rows, `${name} ${cols}x${rows}: ${lines.length} lines`);
      assert.ok(lines.every((l) => widthOf(l) <= cols), `${name} ${cols}x${rows}: a line is wider than the terminal`);
    }
  }
  const colored = frameAt(press(fresh(), 'return'), 120, 30, true);
  assert.ok(colored.includes(`${ESC}[`), 'with color there are codes');
  assert.ok(render(press(fresh(), 'return'), { cols: 120, rows: 30, color: true, truecolor: true, logo }).includes(`${ESC}[38;2;57;255;20m`), 'the brand color in truecolor');
  assert.ok(!frameAt(press(fresh(), 'return'), 120, 30, true).includes('38;2;'), '256-color without COLORTERM');
});

test('render: the header, the stepper, the section title, the panels and the footer of image 5', () => {
  const text = frameAt(fresh(), 120, 36);
  const lines = text.split('\n');
  assert.match(lines[0], /^\s*eminzo \/ installer\s+v9\.9\.9$/, 'the version is right-aligned');
  assert.match(lines[1], /^\s*─{40,}$/);
  assert.match(text, /\[01\] Welcome\s+─+\s+\(02\) Runtimes\s+─+\s+\(03\) Capabilities\s+─+\s+\(04\) Review/);
  assert.match(text, /▎ Welcome to Eminzo/);
  assert.match(text, /Turn GitHub issues into reviewed, gated pull requests\./);
  assert.match(text, /┌─ What will be installed ─+┐/);
  assert.match(text, /┌─ Environment check ─+┐/);
  assert.match(text, /Claude Code\s+—\s+Detected v2\.1\.4/);
  assert.match(text, /Codex\s+—\s+Detected/);
  assert.match(text, /GitHub CLI\s+—\s+Signed in/);
  assert.match(text, /Node\.js\s+—\s+v22\.14\.0/);
  assert.match(text, /▎ Your repositories will not be modified\./);
  assert.match(lines.at(-1), /Enter Continue\s+\|\s+q Quit\s+\[1\/4\]$/);
  assert.match(lines.at(-2), /^\s*─{40,}$/);
  assert.match(text, /└─+┘/);
  assert.match(frameAt(press(fresh(), 'return'), 120, 36), /\(✓\) Welcome\s+─+\s+\[02\] Runtimes/, 'finished steps are checked, the current one is bracketed');
});

test('render: the two panels are side by side when wide and stacked when narrow, never overflowing', () => {
  const side = frameAt(fresh(), 140, 40).split('\n').find((l) => l.includes('What will be installed'));
  assert.ok(side.includes('Environment check'), 'side by side at 140 columns');
  const stacked = frameAt(fresh(), 80, 40).split('\n');
  assert.ok(!stacked.find((l) => l.includes('What will be installed')).includes('Environment check'), 'stacked at 80 columns');
  assert.ok(stacked.every((l) => widthOf(l) <= 80));
  assert.ok(stacked.some((l) => l.includes('Environment check')));
});

test('render: the logo with the wordmark and tagline shows when wide and tall enough, hidden otherwise', () => {
  const wide = frameAt(fresh(), 120, 36).split('\n');
  assert.ok(wide.some((l) => l.includes(logo.mono[3])), 'the mono logo shows on a wide terminal');
  assert.ok(wide.some((l) => /Eminzo\s*$/.test(l) && l.includes(logo.mono[2].trim().slice(0, 3))), 'the wordmark sits next to the logo');
  assert.ok(wide.some((l) => l.includes('Your agent harness for software delivery.')));
  for (const [cols, rows] of [[89, 36], [120, 20], [80, 24]]) {
    const small = frameAt(fresh(), cols, rows);
    assert.ok(!small.includes(logo.mono[3]), `no logo at ${cols}x${rows}`);
    assert.ok(small.split('\n').every((l) => widthOf(l) <= cols));
  }
  assert.ok(!frameAt(press(fresh(), 'return'), 120, 36).includes(logo.mono[3]), 'the logo is on the Welcome step only');
});

test('render: with logoMode image the logo box is left blank and layout() says where it is', () => {
  const { text, logo: at } = layout(fresh(), { cols: 120, rows: 36, color: false, logo, logoMode: 'image' });
  assert.ok(!text.includes(logo.mono[3]));
  assert.ok(at && at.cols === logo.width && at.rows === logo.height);
  const lines = text.split('\n');
  assert.ok(lines.slice(at.row - 1, at.row - 1 + at.rows).every((l) => l.slice(at.col - 1, at.col - 1 + at.cols).trim() === ''), 'the box is empty text');
  assert.ok(lines[at.row - 1 + Math.floor(logo.height / 2) - 1].includes('Eminzo'), 'the wordmark is on the rows of the box');
  assert.equal(layout(press(fresh(), 'return'), { cols: 120, rows: 36, logo, logoMode: 'image' }).logo, null);
  assert.equal(layout(fresh(), { cols: 80, rows: 24, logo, logoMode: 'image' }).logo, null);
});

test('render: runtimes shows detected and not found, the warning for a not-found one, and the at-least-one message', () => {
  const missing = fresh(true, envWith({ runtimes: { claude: { found: true, version: '2.1.4' }, codex: { found: false, version: null } } }));
  let s = press(missing, 'return');
  let text = frameAt(s, 120, 36);
  assert.match(text, /\[x\] Claude Code\s+Detected v2\.1\.4/);
  assert.match(text, /\[ \] Codex\s+Not found/);
  assert.match(text, /▎ Choose your runtimes/);
  s = press(s, 'down', 'space');
  assert.match(frameAt(s, 120, 36), /! Codex not found here/);
  s = press(s, 'space', 'up', 'space', 'return');
  assert.match(frameAt(s, 120, 36), /! Select at least one runtime to continue\./);
  assert.match(frameAt(s, 120, 36).split('\n').at(-1), /↑\/↓ Move.*Space Toggle.*Enter Continue.*b Back.*q Quit\s+\[2\/4\]$/);
});

test('render: tools shows both checked by default with value, size and status, the uncheck subtitle, and that installing switches nothing on', () => {
  let text = frameAt(press(fresh(), 'return', 'return'), 120, 36);
  assert.match(text, /\[x\] CodeGraph\s+~300 MB\s+not installed/);
  assert.match(text, /\[x\] Engram\s+~8 MB\s+installed v3\.8\.0/);
  assert.match(text, /Each one is installed if needed and turned on\. Uncheck what you don't want\./);
  assert.match(text, /Capabilities/);
  assert.doesNotMatch(text, /off by default|Both are selected/);
  assert.doesNotMatch(text, /Clarify/, 'Clarify is always on and is not offered here');
  assert.match(text, /Maps your code/);
  assert.match(text, /Unchecked means not downloaded and turned off/);
  assert.match(text, /eminzo capabilities/);
  text = frameAt(press(fresh(), 'return', 'return', 'down', 'space'), 120, 36);
  assert.match(text, /\[ \] Engram/);
  assert.match(text, /^\s*│ >.*Engram/m, 'the cursor marks the focused row');
});

test('render: review lists exactly what is written and downloaded, for the chosen runtimes and tools', () => {
  let text = frameAt(toReview(), 120, 36);
  assert.match(text, /┌─ Will be written ─+┐/);
  assert.match(text, /┌─ Will be downloaded ─+┐/);
  assert.match(text, /Claude Code\s+~\/\.claude\/skills, ~\/\.claude\/agents/);
  assert.match(text, /Codex\s+~\/\.agents\/skills, ~\/\.codex\/agents/);
  assert.match(text, /"eminzo" in Claude Code and Codex/);
  assert.match(text, /5 file\(s\) to write/);
  assert.match(text, /CodeGraph\s+~300 MB\s+~\/\.eminzo\/tools\/codegraph/, 'Review shows the download sizes before Enter');
  assert.match(text, /Engram\s+~8 MB\s+~\/\.eminzo\/tools\/engram/);
  assert.doesNotMatch(text, /Nothing: no tools selected/);
  assert.match(frameAt(press(fresh(), 'return', 'return', 'space', 'down', 'space', 'return'), 120, 36), /Nothing: no tools selected/);
  assert.match(text.split('\n').at(-1), /Enter Install\s+\|\s+b Back\s+\|\s+q Quit\s+\[4\/4\]$/);
  const onlyCodex = press(fresh(), 'return', 'space', 'return', 'return');
  text = frameAt(onlyCodex, 120, 36);
  assert.doesNotMatch(text, /~\/\.claude\/skills/);
  assert.match(text, /"eminzo" in Codex\b/);
  assert.match(text, /2 file\(s\) to write/);
  assert.match(text, /Engram\s+~8 MB\s+~\/\.eminzo\/tools\/engram/);
});

test('render: summary lists failures with the retry command and the next steps', () => {
  let s = press(fresh(), 'return', 'return', 'return', 'return');
  s = update(s, { type: 'step', id: 'base', status: 'done', note: '12 files' });
  s = update(s, { type: 'step', id: 'codegraph', status: 'done', note: 'installed' });
  s = update(s, { type: 'step', id: 'engram', status: 'failed', note: 'checksum mismatch for engram.tar.gz' });
  s = update(s, { type: 'finished' });
  const text = frameAt(s, 120, 40);
  assert.match(text, /▎ Done, with problems/);
  assert.match(text, /✗ Engram.*checksum mismatch/);
  assert.match(text, /✓ CodeGraph/);
  assert.match(text, /eminzo install --with engram/);
  assert.match(text, /eminzo doctor/);
  assert.match(text, /~\/\.eminzo\/config\.json/);
  assert.match(text, /code_index/);
  assert.match(closingText(s), /✗ Engram/);
  assert.ok(!closingText(s).includes(ESC));
  const ok = update(update(press(toReview(), 'return'), { type: 'step', id: 'base', status: 'done', note: 'installed' }), { type: 'finished' });
  assert.match(frameAt(ok, 120, 40), /▎ Done\n/);
});

test('render: environment problems read as warnings (gh signed out, no git, old Node, skipped files); while checking it says so', () => {
  const bad = fresh(true, { ...ENV, gh: { found: true, signedIn: false }, git: { found: false, version: null }, node: { version: '20.1.0', ok: false } });
  const text = frameAt(bad, 140, 40);
  assert.match(text, /! GitHub CLI\s+—\s+Not signed in \(gh auth login\)/);
  assert.match(text, /! Git\s+—\s+Not found/);
  assert.match(text, /! Node\.js\s+—\s+v20\.1\.0 \(needs 22\.13 or newer\)/);
  assert.match(frameAt(initialState({ ...catalog(), env: null }), 140, 40), /Checking…/);
  const skipped = initialState({ ...catalog(), welcome: { files: { claude: { write: 0, skipped: 2 }, codex: { write: 0, skipped: 0 } } } });
  assert.match(frameAt(skipped, 140, 40), /! Existing files\s+—\s+2 changed by you/);
  const same = initialState({ ...catalog(), welcome: { files: { claude: { write: 0, skipped: 0 }, codex: { write: 0, skipped: 0 } } } });
  assert.match(frameAt(same, 140, 40), /Existing files\s+—\s+Up to date/);
});

test('render: a terminal that is too small says so instead of drawing a broken screen', () => {
  const text = frameAt(fresh(), 30, 8);
  assert.match(text, /too small/i);
  assert.ok(text.split('\n').every((l) => widthOf(l) <= 30));
});

// ---------- terminal and loop with fake streams ----------

function fakeTerm({ cols = 120, rows = 40 } = {}) {
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.raw = [];
  stdin.setRawMode = (on) => { stdin.raw.push(on); stdin.isRaw = on; return stdin; };
  const out = [];
  const stdout = new EventEmitter();
  Object.assign(stdout, { isTTY: true, columns: cols, rows, write: (s) => { out.push(String(s)); return true; } });
  const err = [];
  const stderr = { write: (s) => { err.push(String(s)); return true; } };
  const proc = new EventEmitter();
  return { stdin, stdout, stderr, proc, out, err, text: () => out.join('') };
}

/** Deps that touch nothing: the base install and the tools are recorded and answer as told. */
function fakeDeps({ failTool = null, log = [] } = {}) {
  return {
    log,
    planInstall: () => [{ action: 'create' }, { action: 'create' }, { action: 'update' }, { action: 'same' }],
    installBase: ({ out }) => { log.push('base'); out.write('create ~/x\n'); return 0; },
    toolStatus: (name) => (name === 'engram' ? { installed: true, version: '3.8.0', ok: true } : { installed: false, ok: false }),
    installTool: async (name, { onPhase }) => {
      log.push(`tool ${name}`);
      onPhase?.('download'); onPhase?.('verify');
      if (name === failTool) throw new Error('checksum mismatch for the archive');
      return { name, version: '1.0.0', outcome: 'installed' };
    },
    manifest: { codegraph: { version: '1.6.7' }, engram: { version: '3.8.0' } },
    detect: async () => ENV,
    configs: [],
    writeSwitches(h, sw) { this.configs.push(sw); return { action: 'create', file: '/x' }; },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 25));
const send = async (t, ...chunks) => { for (const c of chunks) { t.stdin.write(c); await settle(); } };
/** Welcome, Runtimes, Tools (both are checked by default), Review, install. */
const INSTALL_BOTH = ['\r', '\r', '\r', '\r'];
/** The same unchecking both tools on the Tools step: only the base. */
const INSTALL_BASE = ['\r', '\r', ' ', 'j', ' ', '\r', '\r'];
const base = (t, deps, extra = {}) => ({ stdin: t.stdin, stdout: t.stdout, stderr: t.stderr, proc: t.proc, env: { HOME: '/nowhere' }, version: '9.9.9', dist: '/nowhere/dist', home: '/nowhere', mcp: true, force: false, deps, ...extra });

test('the loop installs the base and the checked tools, shows progress and the summary, and restores the terminal', async () => {
  const t = fakeTerm();
  const deps = fakeDeps({ failTool: 'engram' });
  const done = runInstallTui(base(t, deps));
  await settle();
  assert.ok(t.text().includes(`${ESC}[?1049h`), 'alternate screen');
  assert.ok(t.text().includes(`${ESC}[?25l`), 'cursor hidden');
  assert.deepEqual(t.stdin.raw, [true]);
  await send(t, ...INSTALL_BOTH);
  await settle();
  assert.deepEqual(deps.log, ['base', 'tool codegraph', 'tool engram']);
  assert.match(strip(t.text()), /✗ Engram.*checksum mismatch/);
  t.stdin.write('x');
  assert.equal(await done, 1, 'a failed tool exits 1');
  assert.ok(t.text().endsWith(`${ESC}[?25h${ESC}[?1049l`) || t.out.slice(-3).join('').includes(`${ESC}[?1049l`), 'restored');
  assert.equal(t.stdin.raw.at(-1), false);
  assert.match(t.out.at(-1), /✗ Engram/, 'the normal screen keeps a plain record');
});

test('cancelling on the first two screens writes nothing and restores the terminal', async () => {
  for (const keys of [['q'], ['\r', '\u001b'], ['\r', 'q'], ['\r', '\r', 'q'], ['\r', '\r', '\r', '\u001b']]) {
    const t = fakeTerm();
    const deps = fakeDeps();
    const done = runInstallTui(base(t, deps));
    await settle();
    for (const k of keys) { t.stdin.write(k); await settle(); await new Promise((r) => setTimeout(r, 60)); }
    assert.equal(await done, 1);
    assert.deepEqual(deps.log, [], 'nothing was installed');
    assert.ok(t.text().includes(`${ESC}[?1049l`));
    assert.ok(t.text().includes(`${ESC}[?25h`));
    assert.equal(t.stdin.raw.at(-1), false);
  }
});

test('ctrl-c, SIGTERM and an uncaught error all restore the terminal and stop listening', async () => {
  const cases = [
    ['ctrl-c', (t) => t.stdin.write('\u0003'), 130],
    ['SIGTERM', (t) => t.proc.emit('SIGTERM'), 143],
    ['uncaught error', (t) => t.proc.emit('uncaughtException', new Error('boom')), 1],
  ];
  for (const [name, trigger, code] of cases) {
    const t = fakeTerm();
    const done = runInstallTui(base(t, fakeDeps()));
    await settle();
    trigger(t);
    assert.equal(await done, code, name);
    assert.ok(t.text().includes(`${ESC}[?25h`), `${name}: cursor back`);
    assert.ok(t.text().includes(`${ESC}[?1049l`), `${name}: main screen back`);
    assert.equal(t.stdin.raw.at(-1), false, `${name}: raw mode off`);
    assert.equal(t.proc.listenerCount('SIGTERM') + t.proc.listenerCount('uncaughtException') + t.proc.listenerCount('SIGINT'), 0, `${name}: no handlers left`);
    if (name === 'uncaught error') assert.match(t.err.join(''), /boom/);
  }
});

test('a resize redraws with the new size', async () => {
  const t = fakeTerm({ cols: 120, rows: 30 });
  const done = runInstallTui(base(t, fakeDeps()));
  await settle();
  const before = t.out.length;
  t.stdout.columns = 80; t.stdout.emit('resize');
  await settle();
  assert.ok(t.out.length > before);
  t.stdin.write('q');
  await done;
});

test('a tool that throws is a failed row; the base failing is reported and the tools still run', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.installBase = () => { throw new Error('disk full'); };
  const done = runInstallTui(base(t, deps));
  await settle();
  await send(t, ...INSTALL_BOTH);
  assert.match(strip(t.text()), /✗ Skills, agents and MCP server.*disk full/);
  assert.deepEqual(deps.log, ['tool codegraph', 'tool engram']);
  t.stdin.write('x');
  assert.equal(await done, 1);
});

// ---------- the choice between the TUI and the text install ----------

const tty = { isTTY: true };

test('shouldUseTui: only on two TTYs, outside CI and dumb terminals, with no tool flag, dry run or --yes', () => {
  const ok = { stdin: tty, stdout: tty, env: { TERM: 'xterm-256color' }, interactive: true };
  assert.equal(shouldUseTui(ok), true);
  assert.equal(shouldUseTui({ ...ok, stdin: { isTTY: false } }), false);
  assert.equal(shouldUseTui({ ...ok, stdout: {} }), false);
  assert.equal(shouldUseTui({ ...ok, env: { CI: '1' } }), false);
  assert.equal(shouldUseTui({ ...ok, env: { CI: 'true' } }), false);
  assert.equal(shouldUseTui({ ...ok, env: { TERM: 'dumb' } }), false);
  assert.equal(shouldUseTui({ ...ok, interactive: false }), false);
  assert.equal(shouldUseTui({ ...ok, env: { NO_COLOR: '1', TERM: 'xterm' } }), true, 'NO_COLOR only turns color off');
});

let dist;
before(() => {
  dist = join(tempDir('eminzo-tui-dist-'), 'dist');
  build({ out: dist });
});

function mainEnv() {
  const dir = tempDir('eminzo-tui-');
  const home = join(dir, 'home');
  return { dir, home, env: { ...process.env, HOME: home, EMINZO_DIST: dist, PATH: `${fakeAgentClis(dir)}${delimiter}${process.env.PATH}`, TERM: 'xterm' } };
}

const sink = (isTTY) => { const chunks = []; return { isTTY, chunks, write: (s) => { chunks.push(String(s)); return true; } }; };

async function run(args, { tty: isTTY, env: extraEnv = {}, tui }) {
  const m = mainEnv();
  const stdout = sink(isTTY);
  const env = { ...m.env, ...extraEnv };
  delete env.CI;
  Object.assign(env, extraEnv);
  const code = await main(args, { env, cwd: m.dir, stdin: { isTTY }, stdout, tui });
  return { code, out: stdout.chunks.join(''), home: m.home };
}

test('install picks the TUI on a terminal, and the unchanged text install otherwise (CI, flags, no TTY)', async () => {
  const calls = [];
  const spy = async (opts) => { calls.push(opts); return 0; };
  const t1 = await run(['install'], { tty: true, tui: spy });
  assert.equal(t1.code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].version, JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version);
  assert.equal(calls[0].mcp, true);
  assert.equal(t1.out, '', 'the text install did not run');
  const t2 = await run(['install', '--no-mcp', '--force'], { tty: true, tui: spy });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].mcp, false);
  assert.equal(calls[1].force, true);

  const never = async () => { throw new Error('the TUI must not open'); };
  const text = await run(['install'], { tty: false, tui: never });
  assert.equal(text.code, 0);
  assert.match(text.out, /installs in your home folder/);
  const reference = text.out;
  for (const [args, extraEnv] of [[['install'], { CI: 'true' }], [['install', '--no-tools'], {}], [['install', '--dry-run'], {}]]) {
    const r = await run(args, { tty: true, env: extraEnv, tui: never });
    assert.match(r.out, /eminzo .* (installs|would install) in your home folder/, args.join(' '));
  }
  const ci = await run(['install'], { tty: true, env: { CI: '1' }, tui: never });
  assert.equal(ci.out.replaceAll(/\S*eminzo-tui-\S*/g, '<tmp>'), reference.replaceAll(/\S*eminzo-tui-\S*/g, '<tmp>'), 'same text with or without a TTY under CI');
  const w = await run(['install', '--with', 'engram', '--dry-run'], { tty: true, tui: never });
  assert.match(w.out, /would install engram/);
});

test('a cancelled TUI writes nothing into the home folder', async () => {
  const m = mainEnv();
  const t = fakeTerm();
  const done = main(['install'], { env: { ...m.env, CI: '' }, cwd: m.dir, stdin: t.stdin, stdout: t.stdout, stderr: t.stderr, proc: t.proc });
  await settle();
  t.stdin.write('q');
  assert.equal(await done, 1);
  assert.equal(existsSync(join(m.home, '.claude')) || existsSync(join(m.home, '.eminzo')), false);
  assert.deepEqual(existsSync(m.home) ? readdirSync(m.home) : [], []);
});

// ---------- installTool progress phases ----------

test('installTool reports each phase as it starts, and a throwing listener never breaks the install', async () => {
  const { createHash } = await import('node:crypto');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const BYTES = Buffer.from('fake-archive-bytes');
  const sha = createHash('sha256').update(BYTES).digest('hex');
  const manifest = { engram: { kind: 'github-release', version: '1.0.0', source: 'a/b', tag: 'v1', assets: { 'linux-x64': { file: 'e.tar.gz', sha256: sha } }, entry: 'engram' } };
  const spawn = (cmd, args) => { writeFileSync(join(args[args.indexOf('-C') + 1], 'engram'), '#!/bin/sh\n'); return { status: 0, stderr: '' }; };
  const fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => BYTES });
  const phases = [];
  await installTool('engram', { home: tempDir('eminzo-phase-'), manifest, platform: 'linux', arch: 'x64', fetch, spawn, exists: () => true, onPhase: (p) => phases.push(p) });
  assert.deepEqual(phases, ['download', 'verify', 'unpack']);
  const res = await installTool('engram', { home: tempDir('eminzo-phase-'), manifest, platform: 'linux', arch: 'x64', fetch, spawn, exists: () => true, onPhase: () => { throw new Error('display broke'); } });
  assert.equal(res.outcome, 'installed');
  void mkdirSync;
});

// ---------- review fixes ----------

test('a drawing that throws restores the terminal and exits 1 with the error on stderr, on the first frame and later', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.render = () => { throw new Error('render exploded'); };
  assert.equal(await runInstallTui(base(t, deps)), 1);
  assert.match(t.err.join(''), /render exploded/);
  assert.ok(t.text().includes(`${ESC}[?1049l`));
  assert.equal(t.stdin.raw.at(-1), false);
  assert.equal(t.proc.listenerCount('uncaughtException'), 0);

  const t2 = fakeTerm();
  const deps2 = fakeDeps();
  let calls = 0;
  deps2.render = (...a) => { calls += 1; if (calls > 1) throw new Error('later'); return render(...a); };
  const done = runInstallTui(base(t2, deps2));
  await settle();
  t2.stdin.write('\r');
  assert.equal(await done, 1);
  assert.equal(t2.stdin.raw.at(-1), false);
});

test('a terminal setup that throws half way is undone: raw mode off, listeners removed', async () => {
  const t = fakeTerm();
  const write = t.stdout.write;
  t.stdout.write = (s) => { if (String(s).includes('?1049h')) throw new Error('no tty'); return write(s); };
  assert.equal(await runInstallTui(base(t, fakeDeps())), 1);
  assert.match(t.err.join(''), /no tty/);
  assert.equal(t.stdin.raw.at(-1), false);
  assert.equal(t.stdin.listenerCount('keypress'), 0);
  assert.equal(t.stdout.listenerCount('resize'), 0);
  assert.equal(t.proc.listenerCount('SIGTERM') + t.proc.listenerCount('uncaughtException'), 0);
});

const EVIL = 'bad \u001b]52;c;SGVsbG8=\u0007 \u001b]0;pwned\u001b\\ \u001b[2J\u001b[31m red \r\nnext\u0007 end';
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test('text from outside (error messages, versions) never reaches the terminal as a control sequence', async () => {
  let s = press(fresh(), 'return', 'return', 'return', 'return');
  s = update(s, { type: 'step', id: 'base', status: 'done', note: 'ok' });
  s = update(s, { type: 'step', id: 'codegraph', status: 'failed', note: EVIL });
  s = update(s, { type: 'step', id: 'engram', status: 'failed', note: '😀'.repeat(200) });
  s = update(s, { type: 'finished' });
  for (const color of [false, true]) {
    for (const cols of [60, 120]) {
      const text = render(s, { cols, rows: 40, color, logo });
      const own = text.replace(/\u001b\[[0-9;]*m/g, '');
      assert.ok(!own.includes(ESC), `color ${color} ${cols}: no foreign escape`);
      assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(own), 'no control characters except the line breaks');
      assert.ok(!own.includes('52;c'), 'the OSC payload is gone, not just its introducer');
      assert.ok(!own.includes('pwned'));
      assert.match(own, /bad\s+red\s+next\s+end/);
      assert.ok(!lone.test(own), 'no surrogate pair is split');
    }
  }
  const closing = closingText(s);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(closing));
  assert.ok(!closing.includes('52;c'));
  assert.match(closing, /bad\s+red\s+next\s+end/);
  const bad = fresh();
  bad.version = `1.0\u001b]52;c;x\u0007.0`;
  bad.items[0].status = 'broken (\u001b[2Jx)';
  assert.ok(!strip(frameAt(press(bad, 'return', 'return'), 120, 30)).includes(ESC));
  bad.env = { ...ENV, runtimes: { claude: { found: true, version: `2.0\u001b]52;c;x\u0007.1` }, codex: { found: false, version: null } }, node: { version: '22\u001b[2J', ok: true } };
  assert.ok(!strip(frameAt(bad, 120, 36)).includes(ESC), 'versions from the environment check are cleaned too');
  assert.ok(!frameAt(bad, 120, 36).includes('52;c'));
  assert.ok(!frameAt(bad, 120, 30).includes('52;c'));
});

test('a failing tool whose message carries control sequences is printed clean in the loop too', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.installTool = async () => { throw new Error(EVIL); };
  const done = runInstallTui(base(t, deps));
  await settle(); await send(t, ...INSTALL_BOTH); await settle();
  t.stdin.write('x');
  await done;
  const everything = t.text();
  assert.ok(!everything.includes(']52;c'));
  assert.ok(!everything.includes('pwned'));
  assert.ok(!everything.includes('[2J\u001b[31m red'), 'the injected CSI is gone');
});

test('Ctrl-C and SIGTERM make install leave the process at once (injected exit); a normal end does not', async () => {
  for (const [code, expected] of [[130, 130], [143, 143], [0, null], [1, null]]) {
    const m = mainEnv();
    const exits = [];
    const got = await main(['install'], { env: { ...m.env, CI: '' }, cwd: m.dir, stdin: tty, stdout: tty, tui: async () => code, exit: (c) => exits.push(c) });
    assert.equal(got, code);
    assert.deepEqual(exits, expected === null ? [] : [expected]);
  }
});

test('skipped files make the TUI exit 1 like the text install, with a warning row and the --force hint', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.installBase = ({ out }) => { out.write('skip ~/.claude/a (changed since eminzo installed it)\nskip ~/.claude/b (not written by eminzo)\n'); return 1; };
  const done = runInstallTui(base(t, deps));
  await settle(); await send(t, ...INSTALL_BOTH); await settle();
  const text = strip(t.text());
  assert.match(text, /! Skills, agents and MCP server\s+2 file\(s\) skipped/);
  assert.match(text, /Done, with problems/);
  assert.match(text, /eminzo install --force/);
  t.stdin.write('x');
  assert.equal(await done, 1);
  assert.match(t.out.at(-1), /! Skills, agents and MCP server: 2 file\(s\) skipped/);
});

test('--yes asks nothing and installs both tools by default; --no-tools skips them; --with picks a subset', async () => {
  const never = async () => { throw new Error('the TUI must not open'); };
  const y = await run(['install', '--yes', '--dry-run'], { tty: true, tui: never });
  assert.match(y.out, /would install codegraph/);
  assert.match(y.out, /would install engram/);
  assert.match(y.out, /codegraph \(~300 MB\), engram \(~8 MB\)/, 'the header keeps the size line');
  assert.match(y.out, /--yes takes the installer's defaults, --no-tools skips them/);
  const none = await run(['install', '--yes', '--no-tools', '--dry-run'], { tty: true, tui: never });
  assert.doesNotMatch(none.out, /would install (codegraph|engram)/);
  assert.match(none.out, /not the managed tools/);
  const one = await run(['install', '--yes', '--with', 'engram', '--dry-run'], { tty: true, tui: never });
  assert.match(one.out, /would install engram/);
  assert.doesNotMatch(one.out, /codegraph/);
  assert.doesNotMatch(one.out, /~8 MB/, 'an explicit --with keeps its plain header');
  const plain = await run(['install', '--with', 'engram', '--dry-run'], { tty: false, tui: never });
  assert.doesNotMatch(plain.out, /~8 MB/, 'the header of --with is unchanged');
});

test('the stepper marks a finished step with (✓), as wide as (02)', () => {
  const text = frameAt(press(fresh(), 'return'), 120, 36);
  assert.match(text, /\(✓\) Welcome/);
  assert.doesNotMatch(text, /\( ✓\)/);
  for (const cols of [80, 120]) for (const sc of [press(fresh(), 'return', 'return', 'return'), press(fresh(), 'return', 'return', 'return', 'return')]) {
    for (const l of frameAt(sc, cols, 36).split('\n')) assert.ok(l.length <= cols, `fits ${cols}`);
  }
});

// ---------- the new flow: runtimes, default tools, the environment check, the logo image ----------

test('with both tools unchecked the loop installs the base for the detected runtimes and no tool at all', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  const seen = [];
  deps.installBase = ({ out, runtimes }) => { deps.log.push('base'); seen.push(runtimes); out.write('create ~/x\n'); return 0; };
  const done = runInstallTui(base(t, deps));
  await settle();
  await send(t, ...INSTALL_BASE);
  await settle();
  assert.deepEqual(deps.log, ['base'], 'no tool was installed');
  assert.deepEqual(seen, [['claude', 'codex']]);
  t.stdin.write('x');
  assert.equal(await done, 0);
});

test('unchecking a runtime installs only the other one; with none checked it does not advance', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  const seen = [];
  deps.installBase = ({ out, runtimes }) => { seen.push(runtimes); return 0; };
  const done = runInstallTui(base(t, deps));
  await settle();
  await send(t, '\r', ' ', '\r', '\r', '\r');   // runtimes: uncheck Claude Code; tools; review; install
  await settle();
  assert.deepEqual(seen, [['codex']]);
  t.stdin.write('x');
  await done;
  const t2 = fakeTerm();
  const d2 = runInstallTui(base(t2, fakeDeps()));
  await settle();
  await send(t2, '\r', ' ', 'j', ' ', '\r');
  assert.match(strip(t2.text()), /Select at least one runtime to continue\./);
  t2.stdin.write('q');
  assert.equal(await d2, 1);
});

test('the environment check fills in after the first frame, and a failing check never breaks the installer', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  let answer;
  deps.detect = () => new Promise((r) => { answer = r; });
  const done = runInstallTui(base(t, deps));
  await settle();
  assert.match(strip(t.text()), /Checking…/);
  answer(ENV);
  await settle();
  assert.match(strip(t.out.at(-1)), /Claude Code\s+—\s+Detected v2\.1\.4/);
  t.stdin.write('q');
  await done;
  const t2 = fakeTerm();
  const d2 = fakeDeps();
  d2.detect = async () => { throw new Error('probe exploded'); };
  const done2 = runInstallTui(base(t2, d2));
  await settle();
  t2.stdin.write('q');
  assert.equal(await done2, 1);
  assert.equal(t2.err.join(''), '', 'no error output for a failed probe');
});

const TINY_PNG = Buffer.from('tiny-png');

test('on iTerm2 and WezTerm the logo is one inline image in the logo box; inside tmux or with EMINZO_NO_IMAGES it is the text logo', async () => {
  const framesFor = async (env) => {
    const t = fakeTerm();
    const done = runInstallTui(base(t, { ...fakeDeps(), mark: () => TINY_PNG }, { env: { HOME: '/nowhere', TERM: 'xterm-256color', ...env } }));
    await settle();
    const first = t.text();
    t.stdin.write('q');
    await done;
    return { first, all: t.text() };
  };
  const b64 = TINY_PNG.toString('base64');
  for (const program of ['iTerm.app', 'WezTerm']) {
    const { first } = await framesFor({ TERM_PROGRAM: program });
    assert.match(first, new RegExp(`${ESC}\\]1337;File=name=ZW1pbnpvLWxvZ28ucG5n;inline=1;size=${TINY_PNG.length};width=${logo.width};height=${logo.height};preserveAspectRatio=1:${b64}\u0007`), program);
    assert.ok(!first.includes(logo.mono[3]) && !first.includes(logo.truecolor[3]), 'the text logo is not drawn too');
  }
  for (const env of [{ TERM_PROGRAM: 'iTerm.app', TMUX: '/tmp/x,1,0' }, { TERM_PROGRAM: 'iTerm.app', EMINZO_NO_IMAGES: '1' }, {}]) {
    const { first } = await framesFor(env);
    assert.ok(!first.includes(']1337;') && !first.includes(`${ESC}_G`), JSON.stringify(env));
    assert.ok(first.includes(logo.ansi256[3]), 'the text logo');
  }
});

test('on Kitty and Ghostty the logo is a graphics-protocol image, deleted when the screen changes and when the installer exits', async () => {
  for (const env of [{ KITTY_WINDOW_ID: '1' }, { TERM_PROGRAM: 'ghostty' }]) {
    const t = fakeTerm();
    const done = runInstallTui(base(t, { ...fakeDeps(), mark: () => TINY_PNG }, { env: { HOME: '/nowhere', TERM: 'xterm-256color', ...env } }));
    await settle();
    assert.ok(t.text().includes(`${ESC}_Ga=T,f=100,t=d,c=${logo.width},r=${logo.height},C=1,q=2,m=0;${TINY_PNG.toString('base64')}${ESC}\\`), 'the image is placed');
    const mark = t.out.length;
    t.stdin.write('\r');
    await settle();
    assert.ok(t.out.slice(mark).join('').includes(`${ESC}_Ga=d,d=A,q=2${ESC}\\`), 'leaving the Welcome screen deletes the image');
    t.stdin.write('q');
    await done;
    const tail = t.out.join('');
    assert.ok(tail.lastIndexOf(`${ESC}_Ga=d,d=A`) < tail.lastIndexOf(`${ESC}[?1049l`) && tail.includes(`${ESC}_Ga=d,d=A,q=2${ESC}\\${ESC}[?25h`) , 'the exit deletes images before leaving the screen');
  }
});

test('a signal exit also deletes the Kitty images', async () => {
  const t = fakeTerm();
  const done = runInstallTui(base(t, { ...fakeDeps(), mark: () => TINY_PNG }, { env: { HOME: '/nowhere', TERM: 'xterm-256color', KITTY_WINDOW_ID: '1' } }));
  await settle();
  t.proc.emit('SIGTERM');
  assert.equal(await done, 143);
  assert.ok(t.text().includes(`${ESC}_Ga=d,d=A,q=2${ESC}\\${ESC}[?25h${ESC}[?1049l`));
});

test('a missing logo image falls back to the text logo instead of failing', async () => {
  const t = fakeTerm();
  const done = runInstallTui(base(t, { ...fakeDeps(), mark: () => { throw new Error('ENOENT'); } }, { env: { HOME: '/nowhere', TERM: 'xterm-256color', TERM_PROGRAM: 'iTerm.app' } }));
  await settle();
  assert.ok(t.text().includes(logo.ansi256[3]));
  t.stdin.write('q');
  assert.equal(await done, 1);
});

test('install through the real main: choosing only Codex in the TUI writes only Codex files into a temporary home', async () => {
  const m = mainEnv();
  const t = fakeTerm();
  const done = main(['install'], { env: { ...m.env, CI: '' }, cwd: m.dir, stdin: t.stdin, stdout: t.stdout, stderr: t.stderr, proc: t.proc });
  await new Promise((r) => setTimeout(r, 400)); // the real environment check (fake claude and codex on the PATH)
  await send(t, '\r', ' ', '\r', ' ', 'j', ' ', '\r', '\r');   // uncheck Claude Code and both tools: nothing is downloaded
  for (let n = 0; n < 100 && !/▎ Done/.test(strip(t.text())); n += 1) await new Promise((r) => setTimeout(r, 50));
  t.stdin.write('x');
  assert.equal(await done, 0);
  assert.ok(existsSync(join(m.home, '.agents', 'skills', 'eminzo-factory')));
  assert.equal(existsSync(join(m.home, '.claude', 'skills')), false);
  assert.equal(existsSync(join(m.home, '.eminzo', 'tools')), false, 'no tool was downloaded');
});

test('--runtimes makes install skip the full-screen installer: the choice is already made', async () => {
  const never = async () => { throw new Error('the TUI must not open'); };
  const r = await run(['install', '--runtimes', 'codex', '--dry-run'], { tty: true, tui: never });
  assert.equal(r.code, 0);
  assert.match(r.out, /not Claude Code \(--runtimes\)/);
});

test('render: git and gh read Checking… while the check runs and Unknown once the budget has ended, never Not found before an answer', () => {
  const running = { ...ENV, git: { found: null, version: null }, gh: { found: null, signedIn: false }, complete: false };
  const during = frameAt(initialState({ ...catalog(), env: running }), 140, 40);
  assert.match(during, /GitHub CLI\s+—\s+Checking…/);
  assert.match(during, /Git\s+—\s+Checking…/);
  assert.doesNotMatch(during, /Not installed/);
  const after = frameAt(initialState({ ...catalog(), env: { ...running, complete: true } }), 140, 40);
  assert.match(after, /GitHub CLI\s+—\s+Unknown/);
  assert.match(after, /Git\s+—\s+Unknown/);
  assert.doesNotMatch(after, /Not installed/);
});

// ---------- PATH offer (ADR 0005) ----------

const withPath = (path = { shell: 'zsh', files: ['~/.zshrc'], onPath: false }) => initialState({ ...catalog(), path });

test('review: the PATH offer is checked by default when the folder is not on the PATH, and p or space toggles it', () => {
  let s = toReview(withPath());
  assert.equal(s.path.checked, true);
  s = press(s, 'p');
  assert.equal(s.path.checked, false);
  s = press(s, 'space');
  assert.equal(s.path.checked, true);
  assert.equal(withPath({ shell: 'zsh', files: ['~/.zshrc'], onPath: true }).path.checked, false, 'already on the PATH: nothing to offer');
  assert.equal(withPath({ shell: null, files: [], onPath: false }).path, null, 'no known rc file: nothing to offer');
  assert.equal(fresh().path, null);
});

test('review: the rows include PATH only when it is checked; the screen names the file that will change', () => {
  const on = press(toReview(withPath()), 'return');
  assert.deepEqual(on.rows.map((r) => r.id), ['base', 'codegraph', 'engram', 'config', 'path']);
  const off = press(toReview(withPath()), 'p', 'return');
  assert.deepEqual(off.rows.map((r) => r.id), ['base', 'codegraph', 'engram', 'config']);
  const text = frameAt(toReview(withPath()), 120, 36);
  assert.match(text, /PATH\s+~\/\.zshrc/);
  assert.match(text, /p PATH/);
  assert.match(frameAt(press(toReview(withPath()), 'p'), 120, 36), /PATH\s+not changed/);
  assert.doesNotMatch(frameAt(toReview(), 120, 36), /PATH/, 'no offer, no line');
});

test('the loop writes the PATH block when checked and tells the person to open a new terminal', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.pathStep = ({ mode, out }) => { deps.log.push(`path ${mode}`); out.write('add ~/.zshrc\n'); };
  const done = runInstallTui(base(t, deps, { env: { HOME: '/nowhere', SHELL: '/bin/zsh', PATH: '/usr/bin' } }));
  await settle();
  await send(t, ...INSTALL_BASE);
  await settle();
  assert.deepEqual(deps.log, ['base', 'path add']);
  assert.match(strip(t.text()), /Open a new terminal \(or run: exec zsh\)/);
  t.stdin.write('x');
  assert.equal(await done, 0);
});

test('the loop does not touch the rc when the person unchecks the PATH offer', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.pathStep = () => { deps.log.push('path'); };
  const done = runInstallTui(base(t, deps, { env: { HOME: '/nowhere', SHELL: '/bin/zsh', PATH: '/usr/bin' } }));
  await settle();
  await send(t, '\r', '\r', '\r', 'p', '\r');
  await settle();
  assert.deepEqual(deps.log, ['base', 'tool codegraph', 'tool engram']);
  assert.ok(!deps.log.includes('path'));
  t.stdin.write('x');
  await done;
});

test('--path through the TUI checks the offer even when the folder is on the PATH; --no-path hides it and writes nothing', async () => {
  const env = { HOME: '/nowhere', SHELL: '/bin/zsh', PATH: '/nowhere/.eminzo/bin:/usr/bin' };
  const add = fakeTerm();
  const addDeps = fakeDeps();
  addDeps.pathStep = ({ mode }) => { addDeps.log.push(`path ${mode}`); };
  const done = runInstallTui(base(add, addDeps, { env, path: 'add' }));
  await settle();
  await send(add, ...INSTALL_BASE);
  await settle();
  assert.deepEqual(addDeps.log, ['base', 'path add']);
  add.stdin.write('x');
  await done;

  const skip = fakeTerm();
  const skipDeps = fakeDeps();
  skipDeps.pathStep = () => { skipDeps.log.push('path'); };
  const done2 = runInstallTui(base(skip, skipDeps, { env: { ...env, PATH: '/usr/bin' }, path: 'skip' }));
  await settle();
  await send(skip, ...INSTALL_BASE);
  await settle();
  assert.doesNotMatch(strip(skip.text()), /PATH/);
  assert.deepEqual(skipDeps.log, ['base']);
  skip.stdin.write('x');
  await done2;
});

test('Done: the open-a-new-terminal hint is brand-colored, names exec <shell>, and is in the closing text', () => {
  let s = press(toReview(withPath()), 'return');
  s = update(update(update(update(s, { type: 'step', id: 'base', status: 'done', note: 'ok' }), { type: 'step', id: 'codegraph', status: 'done', note: 'ok' }), { type: 'step', id: 'engram', status: 'done', note: 'ok' }), { type: 'step', id: 'path', status: 'done', note: 'ok' });
  s = update(s, { type: 'finished' });
  const colored = frameAt(s, 120, 40, true);
  const hint = /Open a new terminal \(or run: exec zsh\) so `eminzo` resolves to ~\/\.eminzo\/bin/;
  assert.match(strip(colored), /Open a new terminal \(or run: exec zsh\) so `eminzo`/);
  assert.match(strip(colored), /resolves to ~\/\.eminzo\/bin/);
  const line = colored.split('\n').find((l) => /Open a new terminal/.test(strip(l)));
  assert.match(line, /\u001b\[[0-9;]*(38;5;(46|82|83)|38;2;57;255;20)m[^\u001b]*Open a new terminal/, 'brand color, not muted');
  assert.doesNotMatch(line, /\u001b\[[0-9;]*38;5;24[0-9]m[^\u001b]*Open a new terminal/);
  assert.match(closingText(s), /Open a new terminal \(or run: exec zsh\) so `eminzo` resolves to ~\/\.eminzo\/bin/);
});

test('review lists what will be turned on and off and the config file that will be written', () => {
  const both = frameAt(toReview(), 120, 40);
  assert.match(both, /Config\s+~\/\.eminzo\/config\.json/);
  assert.match(both, /Turns on: CodeGraph, Engram/);
  const one = frameAt(press(fresh(), 'return', 'return', 'down', 'space', 'return'), 120, 40);
  assert.match(one, /Turns on: CodeGraph/);
  assert.match(one, /Turns off: Engram/);
  const none = frameAt(press(fresh(), 'return', 'return', 'space', 'down', 'space', 'return'), 120, 40);
  assert.match(none, /Turns off: CodeGraph, Engram/);
});

test('the stepper names the step Capabilities and still fits 80 columns', () => {
  for (const cols of [80, 100, 120]) {
    const text = frameAt(press(fresh(), 'return', 'return'), cols, 36);
    for (const l of text.split('\n')) assert.ok([...l].length <= cols, `fits ${cols}`);
  }
  assert.match(frameAt(press(fresh(), 'return', 'return'), 120, 36), /\[03\] Capabilities/);
});

test('the progress rows end with the capability config, and it is written after the tools', () => {
  const s = press(toReview(), 'return');
  assert.deepEqual(s.rows.map((r) => r.id), ['base', 'codegraph', 'engram', 'config']);
});

test('the loop turns on what installed, turns off what was unchecked, and leaves a failed tool off', async () => {
  const t = fakeTerm();
  const deps = fakeDeps({ failTool: 'engram' });
  const done = runInstallTui(base(t, deps));
  await settle();
  await send(t, ...INSTALL_BOTH);
  await settle();
  assert.deepEqual(deps.configs, [{ code_index: true }], 'engram failed: not turned on');
  t.stdin.write('x');
  await done;
  const t2 = fakeTerm();
  const d2 = fakeDeps();
  const done2 = runInstallTui(base(t2, d2));
  await settle();
  await send(t2, ...INSTALL_BASE);
  await settle();
  assert.deepEqual(d2.log, ['base']);
  assert.deepEqual(d2.configs, [{ code_index: false, memory: false }]);
  t2.stdin.write('x');
  await done2;
});

test('a re-run starts from the config: a tool the file turned off is unchecked, an absent key is checked', async () => {
  const h = tempDir('eminzo-tui-rerun-');
  mkdirSync(join(h, '.eminzo'), { recursive: true });
  writeFileSync(join(h, '.eminzo', 'config.json'), JSON.stringify({ code_index: { enabled: false } }));
  const t = fakeTerm();
  const done = runInstallTui(base(t, fakeDeps(), { home: h }));
  await settle();
  await send(t, '\r', '\r');
  const text = strip(t.text());
  assert.match(text, /\[ \] CodeGraph/);
  assert.match(text, /\[x\] Engram/);
  t.stdin.write('q');
  await done;
});

test('the Capabilities step of the real installer shows what each one gives, and Clarify is not offered', async () => {
  const t = fakeTerm({ rows: 50 });
  const done = runInstallTui(base(t, fakeDeps()));
  await settle();
  await send(t, '\r', '\r');
  const flat = strip(t.text()).replace(/[│┌┐└┘─]/g, ' ').replace(/\s+/g, ' ');
  assert.match(flat, /Agents query a map of your code instead of reading files one by one: fewer tokens, faster specs and reviews\. Builds a local index per repository; nothing leaves your machine\./);
  assert.match(flat, /Agents start each job with what earlier jobs in this repository learned: decisions, clarifications, lessons\. Stored only on this machine\./);
  assert.doesNotMatch(flat.split('Capabilities >')[1] ?? flat, /Clarify/);
  t.stdin.write('q');
  await done;
});
