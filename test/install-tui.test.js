// The installer TUI (ADR 0004): pure state and render, terminal restore, and the choice between it and the text install.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { main } from '../cli/src/main.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';
import { initialState, reduce, selectedTools, update } from '../cli/src/tui/state.js';
import { closingText, render } from '../cli/src/tui/render.js';
import { runInstallTui, shouldUseTui } from '../cli/src/tui/install-tui.js';
import { installTool } from '../cli/src/tools.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const logo = JSON.parse(readFileSync(join(repo, 'cli/assets/brand/logo.json'), 'utf8'));
const ESC = '\u001b';
const strip = (s) => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const key = (name, extra = {}) => ({ name, ctrl: false, ...extra });
const press = (state, ...names) => names.reduce((s, n) => reduce(s, typeof n === 'string' ? key(n) : n), state);

const catalog = (mcp = true) => ({
  version: '9.9.9',
  welcome: {
    bullets: ['the skills and agents for Claude Code (~/.claude)', 'the skills and agents for Codex (~/.agents, ~/.codex)', ...(mcp ? ['the "eminzo" MCP server'] : [])],
    plan: '12 files to write',
  },
  mcp,
  tools: [
    { tool: 'codegraph', label: 'CodeGraph', desc: 'Maps your code', size: '~300 MB', status: 'not installed', checked: true },
    { tool: 'engram', label: 'Engram', desc: 'Remembers across sessions', size: '~8 MB', status: 'installed v3.8.0', checked: true },
  ],
});
const fresh = (mcp = true) => initialState(catalog(mcp));

// ---------- reducer ----------

test('welcome: enter goes to the components, q / esc / ctrl-c leave without installing', () => {
  assert.equal(fresh().screen, 'welcome');
  assert.equal(press(fresh(), 'return').screen, 'components');
  for (const k of [key('q'), key('escape'), key('c', { ctrl: true })]) {
    const s = reduce(fresh(), k);
    assert.equal(s.exit.cancelled, true);
    assert.equal(s.exit.code, k.ctrl ? 130 : 1);
  }
  assert.equal(press(fresh(), 'x', 'down').screen, 'welcome');
});

test('components: arrows and j/k move and clamp, space toggles tools, enter starts the install with the checked tools', () => {
  let s = press(fresh(), 'return');
  const at = () => s.items[s.cursor].id;
  s = press(s, 'up');
  assert.equal(s.cursor, 0);
  s = press(s, 'down', 'down', 'j', 'j', 'j');
  assert.equal(at(), 'engram');
  s = press(s, 'down');
  assert.equal(at(), 'engram');
  s = press(s, 'space');
  assert.equal(s.items.find((i) => i.id === 'engram').checked, false);
  s = press(s, 'k', 'space');
  assert.equal(s.items.find((i) => i.id === 'codegraph').checked, false);
  s = press(s, 'space');
  assert.equal(s.items.find((i) => i.id === 'codegraph').checked, true);
  assert.deepEqual(selectedTools(s), ['codegraph']);
  s = press(s, 'return');
  assert.equal(s.screen, 'progress');
  assert.deepEqual(s.rows.map((r) => r.id), ['base', 'codegraph']);
});

test('components: required items are locked and cannot be unchecked; --no-mcp drops the MCP item', () => {
  let s = press(fresh(), 'return');
  assert.deepEqual(s.items.filter((i) => i.locked).map((i) => i.id), ['skills', 'mcp']);
  s = press(s, 'space');
  assert.equal(s.items[0].checked, true);
  s = press(s, 'down', 'space');
  assert.equal(s.items[1].checked, true);
  assert.deepEqual(fresh(false).items.map((i) => i.id), ['skills', 'codegraph', 'engram']);
  assert.equal(press(fresh(false), 'return', 'return').rows[0].label, 'Skills and agents');
});

test('components: esc and q cancel; with nothing checked enter still installs the base', () => {
  const s = press(fresh(), 'return');
  assert.equal(reduce(s, key('escape')).exit.cancelled, true);
  assert.equal(reduce(s, key('q')).exit.code, 1);
  let none = press(s, 'down', 'down', 'space', 'down', 'space', 'return');
  assert.equal(none.screen, 'progress');
  assert.deepEqual(none.rows.map((r) => r.id), ['base']);
});

test('progress and summary: events update the rows; any key leaves; the exit status is 1 when something failed', () => {
  let s = press(fresh(), 'return', 'return');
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
  const ok = update(update(update(update(press(fresh(), 'return', 'return'), { type: 'step', id: 'base', status: 'done', note: '' }), { type: 'step', id: 'codegraph', status: 'done', note: '' }), { type: 'step', id: 'engram', status: 'done', note: '' }), { type: 'finished' });
  assert.equal(reduce(ok, key('x')).exit.code, 0);
});

// ---------- render ----------

const frameAt = (state, cols, rows, color = false) => render(state, { cols, rows, color, logo });
const widthOf = (line) => [...strip(line)].length;

test('render: the logo is on the right when the terminal is wide and tall enough, hidden otherwise', () => {
  const s = fresh();
  const wide = frameAt(s, 120, 30).split('\n');
  assert.ok(wide.some((l) => l.includes(logo.mono[3])), 'the mono logo shows on a wide terminal');
  assert.ok(wide.every((l) => widthOf(l) <= 120));
  assert.ok(wide.length <= 30);
  assert.equal(widthOf(wide[8]), 120 - 2, 'logo lines end at the right margin');
  for (const [cols, rows] of [[99, 30], [120, 14], [80, 24]]) {
    const small = frameAt(s, cols, rows);
    assert.ok(!small.includes(logo.mono[3]), `no logo at ${cols}x${rows}`);
    assert.ok(small.split('\n').every((l) => widthOf(l) <= cols));
    assert.ok(small.split('\n').length <= rows);
  }
});

test('render: every screen fits its size, and NO_COLOR (color false) has no escape codes at all', () => {
  const welcome = fresh();
  const components = press(welcome, 'return');
  const progress = update(press(components, 'return'), { type: 'step', id: 'base', status: 'running', note: 'writing' });
  const summary = update(update(update(progress, { type: 'step', id: 'base', status: 'done', note: '12 files' }), { type: 'step', id: 'codegraph', status: 'failed', note: 'x'.repeat(200) }), { type: 'finished' });
  for (const s of [welcome, components, progress, summary]) {
    for (const [cols, rows] of [[120, 30], [80, 24], [60, 18], [200, 50]]) {
      const text = frameAt(s, cols, rows);
      assert.ok(!text.includes(ESC), `${s.screen} ${cols}x${rows}: no escape codes`);
      const lines = text.split('\n');
      assert.ok(lines.length <= rows, `${s.screen} ${cols}x${rows}: ${lines.length} lines`);
      assert.ok(lines.every((l) => widthOf(l) <= cols), `${s.screen} ${cols}x${rows}: a line is wider`);
    }
  }
  const colored = frameAt(components, 120, 30, true);
  assert.ok(colored.includes(`${ESC}[`), 'with color there are codes');
  assert.ok(render(components, { cols: 120, rows: 30, color: true, truecolor: true, logo }).includes(`${ESC}[38;2;`));
  assert.ok(frameAt(welcome, 120, 30, true).includes(logo.ansi256[5]), 'color uses the 256-color logo');
  assert.ok(render(welcome, { cols: 120, rows: 30, color: true, truecolor: true, logo }).includes(logo.truecolor[5]));
});

test('render: the components screen shows locked, checked and unchecked boxes, status, size and the "nothing is switched on" hint', () => {
  let s = press(fresh(), 'return', 'down', 'down', 'down', 'down', 'space');
  const text = frameAt(s, 120, 30);
  assert.match(text, /\[x\] Skills and agents\s+required/);
  assert.match(text, /\[x\] MCP server\s+required/);
  assert.match(text, /\[x\] CodeGraph\s+~300 MB\s+not installed/);
  assert.match(text, /\[ \] Engram\s+~8 MB\s+installed v3\.8\.0/);
  assert.match(text, /^\s*>.*Engram/m, 'the cursor marks the focused row');
  assert.match(text, /does not switch anything on/);
  assert.match(text, /job capabilities/);
  assert.match(text, /space/);
});

test('render: welcome names the version, what goes where and the keys; summary lists failures with the retry command and next steps', () => {
  const w = frameAt(fresh(), 120, 30);
  assert.match(w, /Eminzo 9\.9\.9/);
  assert.match(w, /~\/\.claude/);
  assert.match(w, /12 files to write/);
  assert.match(w, /Enter/);
  assert.match(w, /q/);
  let s = press(fresh(), 'return', 'return');
  s = update(s, { type: 'step', id: 'base', status: 'done', note: '12 files' });
  s = update(s, { type: 'step', id: 'codegraph', status: 'done', note: 'installed' });
  s = update(s, { type: 'step', id: 'engram', status: 'failed', note: 'checksum mismatch for engram.tar.gz' });
  s = update(s, { type: 'finished' });
  const text = frameAt(s, 120, 40);
  assert.match(text, /✗ Engram.*checksum mismatch/);
  assert.match(text, /✓ CodeGraph/);
  assert.match(text, /eminzo install --with engram/);
  assert.match(text, /eminzo doctor/);
  assert.match(text, /~\/\.eminzo\/config\.json/);
  assert.match(text, /code_index/);
  assert.match(closingText(s), /✗ Engram/);
  assert.ok(!closingText(s).includes(ESC));
});

test('render: a terminal that is too small says so instead of drawing a broken screen', () => {
  const text = frameAt(fresh(), 30, 8);
  assert.match(text, /too small/i);
  assert.ok(text.split('\n').every((l) => widthOf(l) <= 30));
});

// ---------- terminal and loop with fake streams ----------

function fakeTerm({ cols = 120, rows = 30 } = {}) {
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
  };
}

const settle = () => new Promise((r) => setTimeout(r, 25));
const base = (t, deps, extra = {}) => ({ stdin: t.stdin, stdout: t.stdout, stderr: t.stderr, proc: t.proc, env: { HOME: '/nowhere' }, version: '9.9.9', dist: '/nowhere/dist', home: '/nowhere', mcp: true, force: false, deps, ...extra });

test('the loop installs the base and the checked tools, shows progress and the summary, and restores the terminal', async () => {
  const t = fakeTerm();
  const deps = fakeDeps({ failTool: 'engram' });
  const done = runInstallTui(base(t, deps));
  await settle();
  assert.ok(t.text().includes(`${ESC}[?1049h`), 'alternate screen');
  assert.ok(t.text().includes(`${ESC}[?25l`), 'cursor hidden');
  assert.deepEqual(t.stdin.raw, [true]);
  t.stdin.write('\r'); await settle();
  t.stdin.write('\r'); await settle();
  assert.deepEqual(deps.log, ['base', 'tool codegraph', 'tool engram']);
  assert.match(strip(t.text()), /✗ Engram.*checksum mismatch/);
  t.stdin.write('x');
  assert.equal(await done, 1, 'a failed tool exits 1');
  assert.ok(t.text().endsWith(`${ESC}[?25h${ESC}[?1049l`) || t.out.slice(-3).join('').includes(`${ESC}[?1049l`), 'restored');
  assert.equal(t.stdin.raw.at(-1), false);
  assert.match(t.out.at(-1), /✗ Engram/, 'the normal screen keeps a plain record');
});

test('cancelling on the first two screens writes nothing and restores the terminal', async () => {
  for (const keys of [['q'], ['\r', '\u001b'], ['\r', 'q']]) {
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
  t.stdin.write('\r'); await settle(); t.stdin.write('\r'); await settle();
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
  let s = press(fresh(), 'return', 'return');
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
  bad.items[2].status = 'broken (\u001b[2Jx)';
  assert.ok(!strip(frameAt(press(bad, 'return'), 120, 30)).includes(ESC));
  assert.ok(!frameAt(bad, 120, 30).includes('52;c'));
});

test('a failing tool whose message carries control sequences is printed clean in the loop too', async () => {
  const t = fakeTerm();
  const deps = fakeDeps();
  deps.installTool = async () => { throw new Error(EVIL); };
  const done = runInstallTui(base(t, deps));
  await settle(); t.stdin.write('\r'); await settle(); t.stdin.write('\r'); await settle(); await settle();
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
  await settle(); t.stdin.write('\r'); await settle(); t.stdin.write('\r'); await settle(); await settle();
  const text = strip(t.text());
  assert.match(text, /! Skills, agents and MCP server\s+2 file\(s\) skipped/);
  assert.match(text, /Done, with problems/);
  assert.match(text, /eminzo install --force/);
  t.stdin.write('x');
  assert.equal(await done, 1);
  assert.match(t.out.at(-1), /! Skills, agents and MCP server: 2 file\(s\) skipped/);
});

test('--yes accepts the defaults (both tools, sizes printed first); --with and --no-tools override it', async () => {
  const never = async () => { throw new Error('the TUI must not open'); };
  const y = await run(['install', '--yes', '--dry-run'], { tty: true, tui: never });
  assert.match(y.out, /managed tools codegraph \(~300 MB\), engram \(~8 MB\)/);
  assert.match(y.out, /would install codegraph/);
  assert.match(y.out, /would install engram/);
  const none = await run(['install', '--yes', '--no-tools', '--dry-run'], { tty: true, tui: never });
  assert.doesNotMatch(none.out, /would install (codegraph|engram)/);
  assert.match(none.out, /not the managed tools/);
  const one = await run(['install', '--yes', '--with', 'engram', '--dry-run'], { tty: true, tui: never });
  assert.match(one.out, /would install engram/);
  assert.doesNotMatch(one.out, /codegraph/);
  const plain = await run(['install', '--with', 'engram', '--dry-run'], { tty: false, tui: never });
  assert.doesNotMatch(plain.out, /~8 MB/, 'the header of --with is unchanged');
});
