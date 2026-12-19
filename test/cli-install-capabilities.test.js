// `eminzo install` without the installer screen writes the capability switches: --yes takes the defaults (both tools on),
// --no-tools turns them off, --with picks. A tool that fails to install is never turned on; --dry-run writes nothing.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { build } from '../cli/build.mjs';
import { main } from '../cli/src/main.js';
import { homeConfigPath } from '../cli/src/capabilities.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

let dist;
before(() => { dist = join(tempDir('eminzo-icap-dist-'), 'dist'); build({ out: dist }); });

function machine() {
  const dir = tempDir('eminzo-icap-');
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, EMINZO_DIST: dist, EMINZO_TEST_ONLY_SKIP_SELF_INSTALL: '1', PATH: `${fakeAgentClis(dir)}${delimiter}/usr/bin${delimiter}/bin`, TERM: 'xterm' };
  delete env.CI; delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME;
  return { dir, home, env };
}
const sink = () => { const chunks = []; return { isTTY: false, chunks, write: (s) => { chunks.push(String(s)); return true; } }; };
/** A stand-in for the downloader: records what it was asked and fails the names in `fail`. */
const fakeTools = (fail = []) => {
  const calls = [];
  const fn = async (names) => { calls.push(...names); return names.some((n) => fail.includes(n)) ? 1 : 0; };
  return Object.assign(fn, { calls });
};
const run = async (m, args, tools) => {
  const stdout = sink();
  const code = await main(['install', '--no-path', ...args], { env: m.env, cwd: m.dir, stdin: { isTTY: false }, stdout, stderr: sink(), installTools: tools });
  return { code, out: stdout.chunks.join('') };
};
const cfg = (m) => JSON.parse(readFileSync(homeConfigPath(m.home), 'utf8'));

test('--yes installs both tools and turns both on', async () => {
  const m = machine();
  const tools = fakeTools();
  const r = await run(m, ['--yes'], tools);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(tools.calls.sort(), ['codegraph', 'engram']);
  assert.deepEqual(cfg(m), { code_index: { enabled: true }, memory: { enabled: true } });
  assert.match(r.out, /~\/\.eminzo\/config\.json/);
});

test('--yes keeps what the config already chose', async () => {
  const m = machine();
  mkdirSync(join(m.home, '.eminzo'));
  writeFileSync(homeConfigPath(m.home), JSON.stringify({ memory: { enabled: false }, sync: { url: 'u' } }));
  await run(m, ['--yes'], fakeTools());
  assert.deepEqual(cfg(m), { memory: { enabled: false }, sync: { url: 'u' }, code_index: { enabled: true } });
});

test('--yes --no-tools installs nothing and turns both off; --yes --with engram installs and turns on only engram', async () => {
  const none = machine();
  const t1 = fakeTools();
  assert.equal((await run(none, ['--yes', '--no-tools'], t1)).code, 0);
  assert.deepEqual(t1.calls, []);
  assert.deepEqual(cfg(none), { code_index: { enabled: false }, memory: { enabled: false } });
  const one = machine();
  const t2 = fakeTools();
  assert.equal((await run(one, ['--yes', '--with', 'engram'], t2)).code, 0);
  assert.deepEqual(t2.calls, ['engram']);
  assert.deepEqual(cfg(one), { memory: { enabled: true } });
});

test('a tool that fails is reported, exit 1, and is not turned on', async () => {
  const m = machine();
  const r = await run(m, ['--yes'], fakeTools(['codegraph']));
  assert.equal(r.code, 1);
  assert.deepEqual(cfg(m), { memory: { enabled: true } });
});

test('--dry-run writes no config, and a plain install without flags leaves the config alone', async () => {
  const m = machine();
  await run(m, ['--yes', '--dry-run'], fakeTools());
  assert.equal(existsSync(homeConfigPath(m.home)), false);
  await run(m, [], fakeTools());
  assert.equal(existsSync(homeConfigPath(m.home)), false);
});

test('--yes respects a switch the config turned off: that tool is neither downloaded nor turned on, and the header matches', async () => {
  const m = machine();
  mkdirSync(join(m.home, '.eminzo'));
  writeFileSync(homeConfigPath(m.home), JSON.stringify({ code_index: { enabled: false } }));
  const tools = fakeTools();
  const r = await run(m, ['--yes'], tools);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(tools.calls, ['engram']);
  assert.deepEqual(cfg(m), { code_index: { enabled: false }, memory: { enabled: true } });
  assert.match(r.out, /engram \(~8 MB\)/);
  assert.doesNotMatch(r.out, /codegraph/);
  const dry = await run(m, ['--yes', '--dry-run'], fakeTools());
  assert.doesNotMatch(dry.out, /~300 MB/);
});

test('--yes with both switches turned off installs no tool; --with still installs and turns on what was asked, even over a false', async () => {
  const m = machine();
  mkdirSync(join(m.home, '.eminzo'));
  writeFileSync(homeConfigPath(m.home), JSON.stringify({ code_index: { enabled: false }, memory: { enabled: false } }));
  const none = fakeTools();
  assert.equal((await run(m, ['--yes'], none)).code, 0);
  assert.deepEqual(none.calls, []);
  assert.deepEqual(cfg(m), { code_index: { enabled: false }, memory: { enabled: false } });
  const asked = fakeTools();
  await run(m, ['--yes', '--with', 'codegraph'], asked);
  assert.deepEqual(asked.calls, ['codegraph']);
  assert.deepEqual(cfg(m), { code_index: { enabled: true }, memory: { enabled: false } });
});
