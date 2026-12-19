// The installer writes the capability switches to ~/.eminzo/config.json (ADR 0004): it merges only code_index.enabled and
// memory.enabled, keeps every other key, writes atomically with mode 0644, and a re-run starts from what the file says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { applyInstallChoice, homeChoices, homeConfigPath, writeSwitches } from '../cli/src/capabilities.js';
import { tempDir } from './helpers/tmp.js';

const home = () => tempDir('eminzo-caps-home-');
const read = (h) => JSON.parse(readFileSync(homeConfigPath(h), 'utf8'));
const put = (h, text) => { mkdirSync(join(h, '.eminzo'), { recursive: true }); writeFileSync(homeConfigPath(h), text); };

test('writeSwitches creates ~/.eminzo/config.json with mode 0644 and only the two switches', () => {
  const h = home();
  const res = writeSwitches(h, { code_index: true, memory: false });
  assert.equal(res.action, 'create');
  assert.deepEqual(read(h), { code_index: { enabled: true }, memory: { enabled: false } });
  assert.equal(statSync(homeConfigPath(h)).mode & 0o777, 0o644);
});

test('writeSwitches keeps every other key and leaf, and leaves the file alone when nothing changes', () => {
  const h = home();
  put(h, JSON.stringify({ sync: { url: 'https://x.example.com' }, clarify: { enabled: false }, code_index: { enabled: false, note: 'mine' }, other: [1, 2] }, null, 2));
  const res = writeSwitches(h, { code_index: true, memory: true });
  assert.equal(res.action, 'update');
  assert.deepEqual(read(h), { sync: { url: 'https://x.example.com' }, clarify: { enabled: false }, code_index: { enabled: true, note: 'mine' }, other: [1, 2], memory: { enabled: true } });
  assert.equal(writeSwitches(h, { code_index: true, memory: true }).action, 'same');
  const only = writeSwitches(h, { memory: false });
  assert.equal(only.action, 'update');
  assert.equal(read(h).code_index.enabled, true, 'a switch that is not given is untouched');
});

test('writeSwitches refuses a file that is not a JSON object and never replaces it; dryRun writes nothing', () => {
  const h = home();
  put(h, '{ not json');
  const res = writeSwitches(h, { memory: true });
  assert.equal(res.action, 'refuse');
  assert.match(res.reason, /not valid JSON/);
  assert.equal(readFileSync(homeConfigPath(h), 'utf8'), '{ not json');
  put(h, '[1]');
  assert.equal(writeSwitches(h, { memory: true }).action, 'refuse');
  const fresh = home();
  assert.equal(writeSwitches(fresh, { memory: true }, { dryRun: true }).action, 'create');
  assert.equal(existsSync(homeConfigPath(fresh)), false);
});

test('homeChoices reads what the file says per tool, undefined when a key is absent (the installer then defaults to checked)', () => {
  const h = home();
  assert.deepEqual(homeChoices(h), { codegraph: undefined, engram: undefined });
  put(h, JSON.stringify({ code_index: { enabled: false } }));
  assert.deepEqual(homeChoices(h), { codegraph: false, engram: undefined });
  put(h, '{ broken');
  assert.deepEqual(homeChoices(h), { codegraph: undefined, engram: undefined }, 'a broken file is not a choice');
});

test('applyInstallChoice: --yes is both on unless the config already says otherwise; --no-tools is both off; --with X turns X on and touches nothing else', () => {
  const ok = { codegraph: true, engram: true };
  let h = home();
  assert.equal(applyInstallChoice(h, { yes: true, installed: ok }).action, 'create');
  assert.deepEqual(read(h), { code_index: { enabled: true }, memory: { enabled: true } });
  h = home();
  put(h, JSON.stringify({ memory: { enabled: false } }));
  applyInstallChoice(h, { yes: true, installed: ok });
  assert.deepEqual(read(h), { memory: { enabled: false }, code_index: { enabled: true } }, 'an existing choice wins over the default');
  h = home();
  put(h, JSON.stringify({ code_index: { enabled: true }, memory: { enabled: true }, sync: { url: 'u' } }));
  applyInstallChoice(h, { noTools: true });
  assert.deepEqual(read(h), { code_index: { enabled: false }, memory: { enabled: false }, sync: { url: 'u' } });
  h = home();
  put(h, JSON.stringify({ memory: { enabled: true } }));
  applyInstallChoice(h, { with: ['codegraph'], installed: { codegraph: true } });
  assert.deepEqual(read(h), { memory: { enabled: true }, code_index: { enabled: true } });
  h = home();
  applyInstallChoice(h, { yes: true, installed: { codegraph: true, engram: false } });
  assert.deepEqual(read(h), { code_index: { enabled: true } }, 'a tool that failed to install is not turned on');
  h = home();
  assert.equal(applyInstallChoice(h, { dryRun: true, yes: true, installed: ok }).action, 'create');
  assert.equal(existsSync(homeConfigPath(h)), false, '--dry-run writes nothing');
  assert.equal(applyInstallChoice(home(), {}).action, 'none', 'no flag, no change');
});
