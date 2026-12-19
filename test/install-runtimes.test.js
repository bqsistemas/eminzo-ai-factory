// `eminzo install` can target only Claude Code or only Codex (--runtimes), and --yes means "no questions, the defaults":
// every detected runtime and no managed tools.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { build } from '../cli/build.mjs';
import { main } from '../cli/src/main.js';
import { installHeader, install, planInstall } from '../cli/src/install.js';
import { parseRuntimes, detectRuntimesSync } from '../cli/src/runtimes.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

let dist;
before(() => {
  dist = join(tempDir('eminzo-rt-dist-'), 'dist');
  build({ out: dist });
});

const sink = () => { const chunks = []; return { isTTY: false, chunks, write: (s) => { chunks.push(String(s)); return true; } }; };
const quiet = { write: () => true };

function machine({ withClaude = true, withCodex = true } = {}) {
  const dir = tempDir('eminzo-rt-');
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const bin = fakeAgentClis(dir);
  const env = { ...process.env, HOME: home, EMINZO_DIST: dist, EMINZO_TEST_ONLY_SKIP_SELF_INSTALL: '1', PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, TERM: 'xterm' };
  delete env.CI; delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME;
  void withClaude; void withCodex;
  return { dir, home, bin, env };
}

test('parseRuntimes: claude, codex or both, in any order, once each; anything else is a usage error', () => {
  assert.deepEqual(parseRuntimes('claude,codex'), ['claude', 'codex']);
  assert.deepEqual(parseRuntimes('codex'), ['codex']);
  assert.deepEqual(parseRuntimes('codex,claude'), ['claude', 'codex']);
  assert.deepEqual(parseRuntimes('claude,claude'), ['claude']);
  for (const bad of ['', undefined, 'cursor', 'claude,vim', ',']) assert.throws(() => parseRuntimes(bad), /--runtimes/);
});

test('planInstall with runtimes writes only that runtime: claude is ~/.claude, codex is ~/.agents and ~/.codex', () => {
  const { home } = machine();
  const paths = (runtimes) => planInstall({ dist, home, runtimes }).map((s) => s.path);
  const all = paths(undefined);
  const claude = paths(['claude']);
  const codex = paths(['codex']);
  assert.ok(claude.length > 0 && codex.length > 0);
  assert.ok(claude.every((p) => p.startsWith('.claude/')));
  assert.ok(codex.every((p) => p.startsWith('.agents/') || p.startsWith('.codex/')));
  assert.deepEqual([...claude, ...codex].sort(), [...all].sort(), 'together they are everything');
});

test('install --runtimes claude writes only Claude files and registers MCP only in Claude Code; codex is left alone', () => {
  const m = machine();
  const code = install({ selfInstall: false, dist, version: '9.9.9', home: m.home, env: m.env, runtimes: ['claude'], out: quiet });
  assert.equal(code, 0);
  assert.ok(existsSync(join(m.home, '.claude', 'skills', 'eminzo-factory')));
  assert.equal(existsSync(join(m.home, '.agents')), false);
  assert.equal(existsSync(join(m.home, '.codex', 'agents')), false);
  assert.equal(existsSync(join(m.home, '.codex', 'config.toml')), false, 'no MCP entry in Codex');
  const manifest = JSON.parse(readFileSync(join(m.home, '.eminzo', 'install.json'), 'utf8'));
  assert.deepEqual(manifest.mcp, { claude: true, codex: false });
  assert.ok(manifest.files.every((f) => f.path.startsWith('.claude/')));
});

test('a later run for the other runtime adds it and keeps what the first run recorded (nothing is removed)', () => {
  const m = machine();
  install({ selfInstall: false, dist, version: '9.9.9', home: m.home, env: m.env, runtimes: ['claude'], out: quiet });
  const out = [];
  install({ selfInstall: false, dist, version: '9.9.9', home: m.home, env: m.env, runtimes: ['codex'], out: { write: (s) => out.push(s) } });
  assert.ok(!out.join('').includes('remove '), 'the Claude files are not removed by a Codex-only run');
  const manifest = JSON.parse(readFileSync(join(m.home, '.eminzo', 'install.json'), 'utf8'));
  assert.ok(manifest.files.some((f) => f.path.startsWith('.claude/')));
  assert.ok(manifest.files.some((f) => f.path.startsWith('.agents/')));
  assert.deepEqual(manifest.mcp, { claude: true, codex: true });
  assert.equal(existsSync(join(m.home, '.claude', 'skills', 'eminzo-factory')), true);
});

test('the header names only the selected runtimes; with both it is the same text as before', () => {
  const both = installHeader({ version: '1.0.0' });
  assert.equal(both, installHeader({ version: '1.0.0', runtimes: ['claude', 'codex'] }));
  const claude = installHeader({ version: '1.0.0', runtimes: ['claude'] });
  assert.match(claude, /for Claude Code/);
  assert.doesNotMatch(claude, /for Codex/);
  assert.match(claude, /in Claude Code\n/);
  assert.match(installHeader({ version: '1.0.0', runtimes: ['codex'] }), /not Claude Code \(--runtimes\)/);
});

test('detectRuntimesSync: a binary on PATH or a config folder counts; neither means not detected', () => {
  const m = machine();
  assert.deepEqual(detectRuntimesSync({ home: m.home, env: m.env }), { claude: true, codex: true });
  const none = { ...m.env, PATH: '/usr/bin:/bin' };
  assert.deepEqual(detectRuntimesSync({ home: m.home, env: none }), { claude: false, codex: false });
  mkdirSync(join(m.home, '.codex'));
  assert.deepEqual(detectRuntimesSync({ home: m.home, env: none }), { claude: false, codex: true });
});

async function cli(args, m, extra = {}) {
  const stdout = sink();
  const code = await main(args, { env: { ...m.env, ...extra }, cwd: m.dir, stdin: { isTTY: false }, stdout });
  return { code, out: stdout.chunks.join('') };
}

test('--runtimes codex installs only Codex files; a bad value is exit 2; --runtimes works with --dry-run', async () => {
  const m = machine();
  const r = await cli(['install', '--runtimes', 'codex'], m);
  assert.equal(r.code, 0);
  assert.equal(existsSync(join(m.home, '.claude', 'skills')), false);
  assert.ok(existsSync(join(m.home, '.agents', 'skills', 'eminzo-factory')));
  const eq = await cli(['install', '--runtimes=claude', '--dry-run'], machine());
  assert.equal(eq.code, 0);
  assert.doesNotMatch(eq.out, /\.codex|\.agents/);
  const bad = await cli(['install', '--runtimes', 'vim'], machine());
  assert.equal(bad.code, 2);
});

test('--yes: no questions, every detected runtime and both tools; --with picks a subset; none detected means both', async () => {
  const m = machine();
  const y = await cli(['install', '--yes', '--dry-run'], m);
  assert.equal(y.code, 0);
  assert.match(y.out, /would install codegraph/);
  assert.match(y.out, /would install engram/);
  assert.match(y.out, /\.claude/);
  assert.match(y.out, /\.agents/);
  const withTool = await cli(['install', '--yes', '--with', 'engram', '--dry-run'], m);
  assert.match(withTool.out, /would install engram/);
  assert.doesNotMatch(withTool.out, /codegraph/);
  const bare = machine();
  const onlyCodex = { ...bare.env, PATH: `${join(bare.dir, 'only')}${delimiter}/usr/bin${delimiter}/bin` };
  mkdirSync(join(bare.dir, 'only'));
  mkdirSync(join(bare.home, '.codex'));
  const stdout = sink();
  await main(['install', '--yes', '--dry-run'], { env: onlyCodex, cwd: bare.dir, stdin: { isTTY: false }, stdout });
  const text = stdout.chunks.join('');
  assert.match(text, /\.agents/);
  assert.doesNotMatch(text, /\.claude\/skills/);
  const nothing = machine();
  const stdout2 = sink();
  await main(['install', '--yes', '--dry-run'], { env: { ...nothing.env, PATH: '/usr/bin:/bin' }, cwd: nothing.dir, stdin: { isTTY: false }, stdout: stdout2 });
  assert.match(stdout2.chunks.join(''), /\.claude\/skills/);
  assert.match(stdout2.chunks.join(''), /\.agents\/skills/);
  const explicit = await cli(['install', '--yes', '--runtimes', 'claude', '--dry-run'], m);
  assert.doesNotMatch(explicit.out, /\.agents/);
});

test('ADR 0004 and the docs describe the defaults: --yes is detected runtimes and both tools, tools start checked', () => {
  const adr = readFileSync(new URL('../docs/adr/0004-managed-tools-outside-repos.md', import.meta.url), 'utf8');
  assert.match(adr, /`--yes` means no questions and the defaults: every runtime found on this machine and both tools/);
  assert.doesNotMatch(adr, /`--yes` to accept the installer's defaults/);
  assert.match(adr, /four steps: Welcome .*Runtimes .*Capabilities .*both checked.*Review/);
  assert.match(adr, /## Status\s+accepted/);
  for (const doc of ['../cli/README.md', '../docs/guide.md']) {
    const text = readFileSync(new URL(doc, import.meta.url), 'utf8');
    assert.match(text, /--runtimes/, doc);
    assert.doesNotMatch(text, /accepts the installer's defaults/, doc);
    assert.doesNotMatch(text, /no longer installs CodeGraph and Engram/, doc);
    assert.match(text, /`--yes` installs both tools/, doc);
    assert.match(text, /`--no-tools` skips them/, doc);
  }
  const help = readFileSync(new URL('../cli/src/main.js', import.meta.url), 'utf8');
  assert.match(help, /--runtimes claude,codex limits it to those runtimes/);
  assert.match(help, /--yes asks nothing: every runtime found on this machine \(both when none is\) and both tools/);
});

// ---------- review fixes ----------

test('a run limited to some runtimes keeps the install partial when another runtime was left partial or older', () => {
  const manifestOf = (home) => JSON.parse(readFileSync(join(home, '.eminzo', 'install.json'), 'utf8'));
  const a = machine();
  install({ selfInstall: false, dist, version: '1.0.0', home: a.home, env: a.env, out: quiet });
  install({ selfInstall: false, dist, version: '2.0.0', home: a.home, env: a.env, runtimes: ['codex'], out: quiet });
  assert.equal(manifestOf(a.home).version, 'partial', 'older files of the uncovered runtime');
  const b = machine();
  install({ selfInstall: false, dist, version: '1.0.0', home: b.home, env: b.env, out: quiet });
  writeFileSync(join(b.home, '.eminzo', 'install.json'), JSON.stringify({ ...manifestOf(b.home), version: 'partial' }));
  install({ selfInstall: false, dist, version: '1.0.0', home: b.home, env: b.env, runtimes: ['codex'], out: quiet });
  assert.equal(manifestOf(b.home).version, 'partial', 'a partial install stays partial');
  const c = machine();
  install({ selfInstall: false, dist, version: '1.0.0', home: c.home, env: c.env, runtimes: ['claude'], out: quiet });
  install({ selfInstall: false, dist, version: '1.0.0', home: c.home, env: c.env, runtimes: ['codex'], out: quiet });
  assert.equal(manifestOf(c.home).version, '1.0.0', 'same version on both sides is current');
  install({ selfInstall: false, dist, version: '2.0.0', home: a.home, env: a.env, out: quiet });
  assert.equal(manifestOf(a.home).version, '2.0.0', 'a full run clears it');
});

test('--runtimes followed by a flag or by nothing is a usage error that names the accepted values', async () => {
  for (const args of [['install', '--runtimes'], ['install', '--runtimes', '--dry-run'], ['install', '--runtimes=']]) {
    const stderr = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = (s) => { stderr.push(String(s)); return true; };
    let code;
    try { code = (await cli(args, machine())).code; } finally { process.stderr.write = orig; }
    assert.equal(code, 2, args.join(' '));
    assert.match(stderr.join(''), /--runtimes needs a value: claude, codex or claude,codex/, args.join(' '));
  }
});
