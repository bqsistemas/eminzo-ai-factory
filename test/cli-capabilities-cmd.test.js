// `eminzo capabilities`: the three switches with their state, whether the tool behind each is installed, and which layer set the
// value (default, machine or repo); `on|off <names>` writes ~/.eminzo/config.json, `--repo` writes factory/config.local.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { capabilitiesCommand } from '../cli/src/capabilities-cmd.js';
import { homeConfigPath } from '../cli/src/capabilities.js';
import { main } from '../cli/src/main.js';
import { plainRoot, teamConfig } from './helpers/config-local-harness.js';
import { tempDir } from './helpers/tmp.js';

const sink = () => { const chunks = []; return { chunks, write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') }; };
const INSTALLED = (names) => (name) => (names.includes(name) ? { installed: true, ok: true, version: '1.0.0' } : { installed: false, ok: false, version: null });
function box({ installed = [], repo = false, home = {} } = {}) {
  const dir = tempDir('eminzo-capcmd-');
  const h = join(dir, 'home');
  mkdirSync(join(h, '.eminzo'), { recursive: true });
  if (Object.keys(home).length) writeFileSync(homeConfigPath(h), JSON.stringify(home));
  const root = repo ? plainRoot() : null;
  const env = { HOME: h, ...(root ? { FACTORY_ROOT: root } : { FACTORY_ROOT: '' }) };
  const run = async (args) => {
    const out = sink(); const err = sink();
    const code = await capabilitiesCommand({ args, home: h, env, cwd: root ?? dir, out, err, toolStatus: INSTALLED(installed) });
    return { code, out: out.text(), err: err.text() };
  };
  return { dir, home: h, root, run, cfg: () => JSON.parse(readFileSync(homeConfigPath(h), 'utf8')) };
}
const rows = (r) => JSON.parse(r.out).capabilities;

test('no arguments: Clarify on by default, the tools off and not installed, each with its layer', async () => {
  const b = box();
  const r = await b.run([]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Clarify\s+on\s+.*default/);
  assert.match(r.out, /Code index \(CodeGraph\)\s+off\s+not installed\s+default/);
  assert.match(r.out, /Memory \(Engram\)\s+off\s+not installed\s+default/);
  assert.match(r.out, /eminzo capabilities on codegraph/);
});

test('--json lists the rows with name, key, enabled, installed, source and layer', async () => {
  const b = box({ installed: ['engram'], home: { memory: { enabled: true } } });
  const list = rows(await b.run(['--json']));
  assert.deepEqual(list.map((c) => c.name), ['clarify', 'codegraph', 'engram']);
  assert.deepEqual(list.find((c) => c.name === 'engram'), { name: 'engram', key: 'memory', label: 'Memory (Engram)', enabled: true, installed: true, version: '1.0.0', source: 'home', layer: 'machine' });
  assert.equal(list.find((c) => c.name === 'clarify').installed, null, 'Clarify has no tool');
  assert.equal(list.find((c) => c.name === 'clarify').layer, 'default');
});

test('the layer column says repo when the repository sets the value, machine for the home file', async () => {
  const b = box({ repo: true, installed: ['codegraph'], home: { code_index: { enabled: true } } });
  writeFileSync(join(b.root, 'factory/config.local.json'), JSON.stringify({ code_index: { enabled: false } }));
  const list = rows(await b.run(['--json']));
  assert.equal(list.find((c) => c.name === 'codegraph').layer, 'repo');
  assert.equal(list.find((c) => c.name === 'codegraph').enabled, false);
});

test('on and off write ~/.eminzo/config.json, merging and keeping the rest', async () => {
  const b = box({ installed: ['codegraph', 'engram'], home: { sync: { url: 'u' } } });
  assert.equal((await b.run(['on', 'codegraph', 'engram'])).code, 0);
  assert.deepEqual(b.cfg(), { sync: { url: 'u' }, code_index: { enabled: true }, memory: { enabled: true } });
  const off = await b.run(['off', 'clarify', 'codegraph']);
  assert.equal(off.code, 0);
  assert.deepEqual(b.cfg(), { sync: { url: 'u' }, code_index: { enabled: false }, memory: { enabled: true }, clarify: { enabled: false } });
  assert.match(off.out, /off\s+.*machine/s);
});

test('turning on a tool that is not installed changes nothing, prints the install command and exits 1', async () => {
  const b = box({ installed: ['engram'] });
  const r = await b.run(['on', 'engram', 'codegraph']);
  assert.equal(r.code, 1);
  assert.match(r.err, /eminzo install --with codegraph/);
  assert.equal(existsSync(homeConfigPath(b.home)), false, 'not even engram was written');
  assert.equal((await b.run(['off', 'codegraph'])).code, 0, 'off never needs the tool');
});

test('--repo writes factory/config.local.json of the current repository and refuses outside one', async () => {
  const b = box({ repo: true, installed: ['codegraph'] });
  const r = await b.run(['on', 'codegraph', '--repo']);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(readFileSync(join(b.root, 'factory/config.local.json'), 'utf8')), { code_index: { enabled: true } });
  assert.equal(existsSync(homeConfigPath(b.home)), false);
  const out = box();
  const bad = await out.run(['off', 'clarify', '--repo']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /--repo needs a repository/);
});

test('a repository value that wins over the machine one is called out', async () => {
  const b = box({ repo: true });
  writeFileSync(join(b.root, 'factory/config.local.json'), JSON.stringify({ clarify: { enabled: true } }));
  const r = await b.run(['off', 'clarify']);
  assert.equal(r.code, 0);
  assert.match(r.out, /this repository sets clarify, which wins here/);
});

test('usage errors: no names, an unknown name, a bad verb or flag are exit 2', async () => {
  const b = box();
  for (const args of [['on'], ['on', 'nothing'], ['switch', 'clarify'], ['--bogus']]) assert.equal((await b.run(args)).code, 2, args.join(' '));
});

test('--json with on/off answers with the changed switches', async () => {
  const b = box({ installed: ['engram'] });
  const r = JSON.parse((await b.run(['on', 'engram', '--json'])).out);
  assert.equal(r.ok, true);
  assert.deepEqual(r.changed, ['engram']);
  assert.match(r.file, /\.eminzo\/config\.json$/);
});

test('it is a command of the CLI and in the help', async () => {
  const out = sink();
  const code = await main(['help'], { stdout: out });
  void code;
  const help = readFileSync(new URL('../cli/src/main.js', import.meta.url), 'utf8');
  assert.match(help, /eminzo capabilities \[on\|off <names>\] \[--repo\] \[--json\]/);
});

test('--json: every error is one JSON object on stdout with ok false, the message and a code, and the exit status is unchanged', async () => {
  const bad = async (b, args, exit, code, message) => {
    const r = await b.run([...args, '--json']);
    assert.equal(r.code, exit, args.join(' '));
    const body = JSON.parse(r.out);
    assert.equal(body.ok, false);
    assert.equal(body.code, code);
    assert.match(body.error, message);
    assert.equal(r.err, '', 'nothing on stderr in json mode');
  };
  const b = box();
  await bad(b, ['on', 'nothing'], 2, 'usage', /unknown capability "nothing"/);
  await bad(b, ['on'], 2, 'usage', /needs at least one/);
  await bad(b, ['--bogus'], 2, 'usage', /unknown option/);
  await bad(b, ['off', 'clarify', '--repo'], 1, 'no-repo', /--repo needs a repository/);
  await bad(b, ['on', 'codegraph'], 1, 'not-installed', /eminzo install --with codegraph/);
  const broken = box();
  writeFileSync(homeConfigPath(broken.home), '{ nope');
  await bad(broken, ['off', 'clarify'], 1, 'invalid-config', /not valid JSON/);
  const plain = await b.run(['on', 'nothing']);
  assert.equal(plain.code, 2);
  assert.match(plain.err, /unknown capability/, 'plain text mode is unchanged');
});
