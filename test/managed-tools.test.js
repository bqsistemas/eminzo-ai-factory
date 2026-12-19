// ADR 0004: tools live in ~/.eminzo/tools/<name>/<version>/, pinned and verified, installed only by `eminzo install`.
// The core takes fetch, spawn and the platform as arguments, so no test touches the network or a real home.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';
import { installTool, installTools, loadManifest, parseWith, platformKey, removeTools, toolPath, toolStatus } from '../cli/src/tools.js';
import { installHeader } from '../cli/src/install.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
const sha = (data) => createHash('sha256').update(data).digest('hex');
const BYTES = Buffer.from('fake-archive-bytes');

/** A manifest for tests: one release tool (sha of BYTES for linux-x64) and one npm tool. */
function manifest(overrides = {}) {
  return {
    engram: {
      kind: 'github-release', version: '1.0.0', source: 'acme/engram', tag: 'v1.0.0',
      assets: { 'linux-x64': { file: 'engram_1.0.0_linux_amd64.tar.gz', sha256: sha(BYTES) }, 'win32-x64': { file: 'engram_1.0.0_windows_amd64.zip', sha256: sha(BYTES) } },
      entry: 'engram', windowsEntry: 'engram.exe',
    },
    codegraph: {
      kind: 'npm', version: '2.0.0', source: '@acme/codegraph', dir: 'codegraph', platforms: ['linux-x64'],
      entry: 'node_modules/.bin/codegraph', windowsEntry: 'node_modules/.bin/codegraph.cmd',
    },
    ...overrides,
  };
}

/** Shipped npm files for the fake manifest. */
function shipped() {
  const dir = tempDir('eminzo-shipped-');
  mkdirSync(join(dir, 'codegraph'));
  writeFileSync(join(dir, 'codegraph/package.json'), '{"name":"t","version":"0.0.0"}');
  writeFileSync(join(dir, 'codegraph/package-lock.json'), '{"lockfileVersion":3}');
  return dir;
}

const okFetch = (log = []) => async (url) => { log.push(url); return { ok: true, status: 200, arrayBuffer: async () => BYTES }; };

/** A fake spawn: tar "unpacks" an engram binary into -C, npm "installs" a codegraph bin into --prefix. */
function fakeSpawn(log = [], { npmStatus = 0, tarStatus = 0 } = {}) {
  return (cmd, args) => {
    log.push([cmd, ...args]);
    if (cmd === 'tar') {
      if (tarStatus === 0) writeFileSync(join(args[args.indexOf('-C') + 1], 'engram'), '#!/bin/sh\necho engram\n');
      return { status: tarStatus, stderr: tarStatus ? 'tar: broken' : '' };
    }
    if (cmd === 'npm' || cmd === 'npm.cmd') {
      if (npmStatus !== 0) return { status: npmStatus, stderr: 'npm ERR! boom' };
      const bin = join(args[args.indexOf('--prefix') + 1], 'node_modules/.bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'codegraph'), '#!/bin/sh\necho codegraph\n');
      return { status: 0, stderr: '' };
    }
    return { status: 1, stderr: 'unexpected' };
  };
}

function ctx(extra = {}) {
  const home = tempDir('eminzo-tools-home-');
  return { home, manifest: manifest(), shipped: shipped(), platform: 'linux', arch: 'x64', fetch: okFetch(), spawn: fakeSpawn(), ...extra };
}

const leftovers = (home, name) => (existsSync(join(home, '.eminzo/tools', name)) ? readdirSync(join(home, '.eminzo/tools', name)) : []);

test('the shipped manifest pins codegraph (lockfile) and engram (a sha256 per platform) and the lockfile pins the same version', () => {
  const m = loadManifest();
  assert.equal(m.codegraph.kind, 'npm');
  assert.match(m.codegraph.version, /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(readFileSync(join(repo, 'cli/tools/codegraph/package-lock.json'), 'utf8'));
  assert.equal(lock.packages['node_modules/@colbymchenry/codegraph'].version, m.codegraph.version);
  assert.equal(JSON.parse(readFileSync(join(repo, 'cli/tools/codegraph/package.json'), 'utf8')).dependencies['@colbymchenry/codegraph'], m.codegraph.version);
  assert.equal(m.engram.kind, 'github-release');
  const keys = Object.keys(m.engram.assets).sort();
  assert.deepEqual(keys, ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const a of Object.values(m.engram.assets)) {
    assert.match(a.sha256, /^[0-9a-f]{64}$/);
    assert.ok(a.file.includes(m.engram.version));
  }
  assert.ok(JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).files.includes('tools/'), 'the manifest ships in the package');
});

test('platformKey maps node platform and arch', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(platformKey('linux', 'x64'), 'linux-x64');
});

test('a release tool installs under ~/.eminzo/tools/<name>/<version>/, from the pinned url, and is runnable by absolute path', async () => {
  const c = ctx(); const urls = [];
  c.fetch = okFetch(urls);
  const res = await installTool('engram', c);
  assert.equal(res.outcome, 'installed');
  assert.deepEqual(urls, ['https://github.com/acme/engram/releases/download/v1.0.0/engram_1.0.0_linux_amd64.tar.gz']);
  const want = join(c.home, '.eminzo/tools/engram/1.0.0/engram');
  assert.equal(toolPath('engram', c), want);
  assert.deepEqual(toolStatus('engram', c), { installed: true, version: '1.0.0', path: want, ok: true, problem: null });
  assert.ok((statSync(want).mode & 0o111) !== 0, 'executable');
  assert.deepEqual(leftovers(c.home, 'engram'), ['1.0.0'], 'no stage folder left');
});

test('a checksum mismatch refuses before unpacking and leaves nothing installed', async () => {
  const log = [];
  const c = ctx({ spawn: fakeSpawn(log), fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('tampered') }) });
  await assert.rejects(installTool('engram', c), /checksum/i);
  assert.equal(log.filter(([cmd]) => cmd === 'tar').length, 0, 'nothing was unpacked');
  assert.deepEqual(leftovers(c.home, 'engram'), []);
  assert.equal(toolPath('engram', c), null);
});

test('an interrupted download or unpack leaves no half-installed folder', async () => {
  const dies = ctx({ fetch: async () => { throw new Error('socket hang up'); } });
  await assert.rejects(installTool('engram', dies), /socket hang up/);
  assert.deepEqual(leftovers(dies.home, 'engram'), []);
  const http = ctx({ fetch: async () => ({ ok: false, status: 404, arrayBuffer: async () => BYTES }) });
  await assert.rejects(installTool('engram', http), /404/);
  assert.deepEqual(leftovers(http.home, 'engram'), []);
  const bad = ctx({ spawn: fakeSpawn([], { tarStatus: 1 }) });
  await assert.rejects(installTool('engram', bad), /unpack/i);
  assert.deepEqual(leftovers(bad.home, 'engram'), []);
  const noBinary = ctx({ spawn: () => ({ status: 0, stderr: '' }) });
  await assert.rejects(installTool('engram', noBinary), /not in the archive|missing/i);
  assert.deepEqual(leftovers(noBinary.home, 'engram'), []);
});

test('an unsupported platform is refused clearly, with nothing downloaded', async () => {
  const urls = [];
  const c = ctx({ platform: 'freebsd', fetch: okFetch(urls) });
  await assert.rejects(installTool('engram', c), /freebsd-x64/);
  await assert.rejects(installTool('codegraph', c), /freebsd-x64/);
  assert.deepEqual(urls, []);
  assert.deepEqual(leftovers(c.home, 'engram'), []);
});

test('windows takes the zip, unpacks it with tar and runs engram.exe', async () => {
  const log = [];
  const c = ctx({ platform: 'win32', spawn: (cmd, args) => { log.push([cmd, ...args]); writeFileSync(join(args[args.indexOf('-C') + 1], 'engram.exe'), 'MZ'); return { status: 0, stderr: '' }; } });
  await installTool('engram', c);
  assert.equal(log[0][0], 'tar');
  assert.match(log[0].join(' '), /\.zip/);
  assert.equal(toolPath('engram', c), join(c.home, '.eminzo/tools/engram/1.0.0/engram.exe'));
});

test('a missing tar on the machine refuses clearly', async () => {
  const c = ctx({ spawn: () => ({ error: Object.assign(new Error('spawn tar ENOENT'), { code: 'ENOENT' }), status: null, stderr: '' }) });
  await assert.rejects(installTool('engram', c), /tar/);
  assert.deepEqual(leftovers(c.home, 'engram'), []);
});

test('an npm tool installs with npm ci from the shipped lockfile, with scripts off, and never from the PATH', async () => {
  const log = [];
  const c = ctx({ spawn: fakeSpawn(log) });
  const res = await installTool('codegraph', c);
  assert.equal(res.outcome, 'installed');
  const [cmd, ...args] = log[0];
  assert.equal(cmd, 'npm');
  assert.deepEqual(args.slice(0, 4), ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);
  const stage = args[args.indexOf('--prefix') + 1];
  assert.equal(dirname(stage), join(c.home, '.eminzo/tools/codegraph'), 'staged beside the final folder so the rename is atomic');
  assert.equal(toolPath('codegraph', c), join(c.home, '.eminzo/tools/codegraph/2.0.0/node_modules/.bin/codegraph'));
  assert.equal(readFileSync(join(c.home, '.eminzo/tools/codegraph/2.0.0/package-lock.json'), 'utf8'), '{"lockfileVersion":3}');
  assert.deepEqual(leftovers(c.home, 'codegraph'), ['2.0.0']);
});

test('a failing npm ci reports its output and leaves nothing installed', async () => {
  const c = ctx({ spawn: fakeSpawn([], { npmStatus: 1 }) });
  await assert.rejects(installTool('codegraph', c), /npm ERR! boom/);
  assert.deepEqual(leftovers(c.home, 'codegraph'), []);
  assert.equal(toolPath('codegraph', c), null);
});

test('a tool that is not installed has a null path and a plain status', () => {
  const c = ctx();
  assert.equal(toolPath('engram', c), null);
  assert.deepEqual(toolStatus('engram', c), { installed: false, version: null, path: null, ok: false, problem: null });
  assert.throws(() => toolStatus('nope', c), /unknown tool/);
});

test('a tool whose binary is gone or changed is broken, and its path is null', async () => {
  const c = ctx();
  await installTool('engram', c);
  const file = toolPath('engram', c);
  writeFileSync(file, 'something else');
  const changed = toolStatus('engram', c);
  assert.equal(changed.installed, true);
  assert.equal(changed.ok, false);
  assert.match(changed.problem, /integrity|changed/);
  assert.equal(toolPath('engram', c), null);
  rmSync(file);
  assert.match(toolStatus('engram', c).problem, /missing/);
  await installTool('codegraph', c);
  rmSync(toolPath('codegraph', c));
  assert.match(toolStatus('codegraph', c).problem, /missing/);
});

test('installing again keeps a healthy install, repairs a broken one and drops older versions', async () => {
  const urls = [];
  const c = ctx({ fetch: okFetch(urls) });
  await installTool('engram', c);
  assert.equal((await installTool('engram', c)).outcome, 'present');
  assert.equal(urls.length, 1, 'a healthy install is not downloaded again');
  writeFileSync(toolPath('engram', c), 'broken');
  assert.equal((await installTool('engram', c)).outcome, 'installed');
  assert.equal(toolStatus('engram', c).ok, true);
  mkdirSync(join(c.home, '.eminzo/tools/engram/0.9.0'));
  await installTool('engram', c);
  assert.deepEqual(leftovers(c.home, 'engram'), ['1.0.0']);
});

test('installTools reports each tool, keeps going after a failure and returns 1; a dry run needs no network', async () => {
  const lines = []; const out = { write: (s) => lines.push(s) };
  const c = ctx({ spawn: fakeSpawn([], { npmStatus: 1 }) });
  const code = await installTools(['codegraph', 'engram'], { ...c, out });
  assert.equal(code, 1);
  const text = lines.join('');
  assert.match(text, /codegraph 2\.0\.0: failed/);
  assert.match(text, /engram 1\.0\.0: installed/);
  assert.equal(toolStatus('engram', c).ok, true, 'the failed tool does not undo the other');

  const urls = []; const dry = [];
  const d = ctx({ fetch: okFetch(urls) });
  assert.equal(await installTools(['engram'], { ...d, dryRun: true, out: { write: (s) => dry.push(s) } }), 0);
  assert.match(dry.join(''), /would install engram 1\.0\.0/);
  assert.deepEqual(urls, []);
  assert.equal(existsSync(join(d.home, '.eminzo')), false);
});

test('parseWith takes a comma list of known tools and refuses others', () => {
  assert.deepEqual(parseWith('codegraph,engram'), ['codegraph', 'engram']);
  assert.deepEqual(parseWith('engram,engram'), ['engram']);
  assert.throws(() => parseWith('foo'), /unknown tool: foo \(accepted: codegraph, engram\)/);
  assert.throws(() => parseWith(''), /--with needs/);
  assert.throws(() => parseWith(undefined), /--with needs/);
});

test('removeTools removes ~/.eminzo/tools and nothing else', () => {
  const c = ctx();
  mkdirSync(join(c.home, '.eminzo/tools/engram/1.0.0'), { recursive: true });
  writeFileSync(join(c.home, '.eminzo/tools/engram/1.0.0/engram'), 'x');
  writeFileSync(join(c.home, '.eminzo/index.sqlite'), 'keep');
  mkdirSync(join(c.home, '.engram'));
  writeFileSync(join(c.home, '.engram/data'), 'mine');
  const lines = [];
  removeTools(c.home, { dryRun: true, out: { write: (s) => lines.push(s) } });
  assert.ok(existsSync(join(c.home, '.eminzo/tools')), 'dry run removes nothing');
  assert.match(lines.join(''), /remove ~\/\.eminzo\/tools/);
  removeTools(c.home, { out: { write: () => {} } });
  assert.equal(existsSync(join(c.home, '.eminzo/tools')), false);
  assert.equal(readFileSync(join(c.home, '.eminzo/index.sqlite'), 'utf8'), 'keep');
  assert.equal(readFileSync(join(c.home, '.engram/data'), 'utf8'), 'mine');
  assert.equal(removeTools(c.home, { out: { write: () => {} } }), false, 'nothing to remove the second time');
});

test('installHeader is unchanged without tools and lists them when selected', () => {
  const before = installHeader({ version: '9.9.9' });
  assert.doesNotMatch(before, /managed tool/i);
  assert.equal(installHeader({ version: '9.9.9', tools: [] }), before);
  const withTools = installHeader({ version: '9.9.9', tools: ['codegraph', 'engram'] });
  assert.match(withTools, /managed tools codegraph, engram \(~\/\.eminzo\/tools\)/);
  assert.match(installHeader({ version: '9.9.9', tools: ['engram'], dryRun: true }), /would install/);
});

test('with a real tar, an archive is checked before it is unpacked and the binary is extracted', { skip: process.platform === 'win32' }, async () => {
  const work = tempDir('eminzo-tar-');
  mkdirSync(join(work, 'src'));
  writeFileSync(join(work, 'src/engram'), '#!/bin/sh\necho hi\n');
  assert.equal(spawnSync('tar', ['-czf', join(work, 'a.tar.gz'), '-C', join(work, 'src'), 'engram']).status, 0);
  const bytes = readFileSync(join(work, 'a.tar.gz'));
  const m = manifest();
  m.engram.assets['linux-x64'].sha256 = sha(bytes);
  m.engram.assets[platformKey(process.platform, process.arch)] = { file: 'a.tar.gz', sha256: sha(bytes) };
  const c = ctx({ manifest: m, platform: process.platform, arch: process.arch, fetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes }), spawn: undefined });
  await installTool('engram', c);
  const status = toolStatus('engram', c);
  assert.equal(status.ok, true, status.problem);
  assert.equal(spawnSync(status.path, { encoding: 'utf8' }).stdout.trim(), 'hi');
});

// --- the eminzo command ------------------------------------------------------------------------------------------------

let dist;
before(() => {
  dist = join(tempDir('eminzo-tools-dist-'), 'dist');
  build({ out: dist });
});

/** A temp HOME, fake claude/codex, and a fake `npm`/`tar` free environment: the command is only run where no network is needed. */
function sandbox() {
  const dir = tempDir('eminzo-tools-cmd-');
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', HOME: home, EMINZO_DIST: dist, PATH: `${fakeAgentClis(dir)}${delimiter}${process.env.PATH}` };
  delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME; delete env.EMINZO_ENGINE; delete env.FACTORY_ROOT;
  const run = (args, extra = {}) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
  return { dir, home, env, run };
}

test('eminzo install without flags prints exactly what it printed before: no tool line, no tools folder', () => {
  const t = sandbox();
  const res = t.run(['install']);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /managed tool/i);
  assert.equal(existsSync(join(t.home, '.eminzo/tools')), false);
  assert.equal(t.run(['install', '--no-tools']).status, 0);
  assert.equal(existsSync(join(t.home, '.eminzo/tools')), false);
});

test('eminzo install parses --with, refuses unknown tools and --with together with --no-tools', () => {
  const t = sandbox();
  const bad = t.run(['install', '--with', 'foo']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown tool: foo/);
  assert.equal(t.run(['install', '--with']).status, 2);
  const both = t.run(['install', '--with', 'engram', '--no-tools']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /--with and --no-tools/);
  assert.equal(existsSync(join(t.home, '.claude')), false, 'a usage error installs nothing');
  const dry = t.run(['install', '--dry-run', '--with=codegraph,engram']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /managed tools codegraph, engram/);
  assert.match(dry.stdout, /would install codegraph \d/);
  assert.match(dry.stdout, /would install engram \d/);
  assert.equal(existsSync(join(t.home, '.eminzo/tools')), false);
});

test('eminzo doctor reports each tool: not installed, installed, broken', () => {
  const t = sandbox();
  const json = (extra) => JSON.parse(t.run(['doctor', '--json'], extra).stdout).checks.filter((c) => c.id.startsWith('tool_'));
  const none = json();
  assert.deepEqual(none.map((c) => c.id), ['tool_codegraph', 'tool_engram']);
  for (const c of none) { assert.equal(c.level, 'ok'); assert.match(c.detail, /not installed/); }
  assert.match(t.run(['doctor']).stdout, /codegraph: not installed/);

  const m = loadManifest();
  const dir = join(t.home, '.eminzo/tools/engram', m.engram.version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'engram'), 'x');
  const broken = json().find((c) => c.id === 'tool_engram');
  assert.equal(broken.level, 'warn');
  assert.match(broken.detail, /broken/);
  assert.notEqual(t.run(['doctor']).stdout.includes('FAIL  engram'), true, 'a broken optional tool is a warning');
});

test('eminzo uninstall removes the managed tools and leaves a tool the person installed elsewhere', () => {
  const t = sandbox();
  t.run(['install']);
  const m = loadManifest();
  const dir = join(t.home, '.eminzo/tools/engram', m.engram.version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'engram'), 'x');
  mkdirSync(join(t.home, '.local/bin'), { recursive: true });
  writeFileSync(join(t.home, '.local/bin/engram'), 'mine');
  mkdirSync(join(t.home, '.codegraph'));
  const dry = t.run(['uninstall', '--dry-run']);
  assert.match(dry.stdout, /remove ~\/\.eminzo\/tools/);
  assert.ok(existsSync(dir));
  const res = t.run(['uninstall']);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(existsSync(join(t.home, '.eminzo/tools')), false);
  assert.equal(readFileSync(join(t.home, '.local/bin/engram'), 'utf8'), 'mine');
  assert.ok(existsSync(join(t.home, '.codegraph')));
});
