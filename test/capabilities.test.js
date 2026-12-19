// Capability switches read in layers (ADR 0004): default off < ~/.eminzo/config.json < factory/config.json < config.local.json.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused, validateLocal } from '../factory/lib/util.js';
import { capabilitiesText, readCapabilities, resolveCapabilities } from '../factory/lib/capabilities.js';
import { repo, runAsync, teamConfig, plainRoot, writeLocal, setup, ok } from './helpers/config-local-harness.js';
import { tempDir } from './helpers/tmp.js';

const homeWith = (value) => {
  const home = tempDir('caps-home-');
  if (value !== undefined) {
    mkdirSync(join(home, '.eminzo'), { recursive: true });
    writeFileSync(join(home, '.eminzo/config.json'), typeof value === 'string' ? value : JSON.stringify(value));
  }
  return home;
};
const rootWith = (team) => plainRoot({ ...teamConfig(), ...team });
const lean = ({ sources, ...rest }) => rest; // the per-leaf sources have their own test
const read = (root, home) => readCapabilities({ root, env: { HOME: home } });

describe('capabilities', { concurrency: true }, () => {
  test('Clarify is on by default and the code index and memory are off, with source default, when no file says anything', () => {
    const got = read(plainRoot(), homeWith());
    assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, lean(v)])), {
      clarify: { enabled: true, source: 'default' },
      code_index: { enabled: false, source: 'default' },
      memory: { enabled: false, source: 'default' },
      issue_comments: { from: 'author', answers_needs_info: 'author', source: 'default' },
    });
  });

  test('Clarify can still be turned off by a layer, for baseline measurements', () => {
    const off = resolveCapabilities({ home: { clarify: { enabled: false } } });
    assert.deepEqual(lean(off.clarify), { enabled: false, source: 'home' });
    const local = resolveCapabilities({ home: { clarify: { enabled: false } }, local: { clarify: { enabled: true } } });
    assert.equal(local.clarify.enabled, true);
  });

  test('each layer wins over the one below it', () => {
    const home = homeWith({ clarify: { enabled: true }, code_index: { enabled: true }, memory: { enabled: true }, sync: { url: 'https://x.example.com' } });
    const root = rootWith({ code_index: { enabled: false }, memory: { enabled: false } });
    writeLocal(root, { memory: { enabled: true } });
    const got = read(root, home);
    assert.deepEqual(lean(got.clarify), { enabled: true, source: 'home' });
    assert.deepEqual(lean(got.code_index), { enabled: false, source: 'team' });
    assert.deepEqual(lean(got.memory), { enabled: true, source: 'local' });
  });

  test('a layer may set only one leaf of issue_comments; the others fall through', () => {
    const home = homeWith({ issue_comments: { from: 'team', answers_needs_info: 'team' } });
    const root = rootWith({ issue_comments: { answers_needs_info: 'author' } });
    const got = read(root, home);
    assert.equal(got.issue_comments.from, 'team');
    assert.equal(got.issue_comments.answers_needs_info, 'author');
    assert.equal(got.issue_comments.source, 'team');
    writeLocal(root, { issue_comments: { from: 'author' } });
    const again = read(root, home);
    assert.equal(again.issue_comments.from, 'author');
    assert.equal(again.issue_comments.answers_needs_info, 'author');
    assert.equal(again.issue_comments.source, 'local');
  });

  test('each leaf keeps its own source, in the answer and in the text', () => {
    const home = homeWith({ issue_comments: { from: 'team' } });
    const root = rootWith({ issue_comments: { answers_needs_info: 'team' } });
    const got = read(root, home);
    assert.deepEqual(got.issue_comments.sources, { from: 'home', answers_needs_info: 'team' });
    assert.equal(got.issue_comments.source, 'team');
    assert.deepEqual(got.memory.sources, { enabled: 'default' });
    const text = capabilitiesText(got);
    assert.match(text, /^issue_comments\.from team home$/m);
    assert.match(text, /^issue_comments\.answers_needs_info team team$/m);
  });

  test('resolveCapabilities is pure: the layers in, the answer out', () => {
    const got = resolveCapabilities({ home: { memory: { enabled: true } }, team: null, local: { clarify: { enabled: true } } });
    assert.deepEqual(lean(got.memory), { enabled: true, source: 'home' });
    assert.deepEqual(lean(got.clarify), { enabled: true, source: 'local' });
    assert.deepEqual(lean(got.code_index), { enabled: false, source: 'default' });
  });

  for (const [where, key, value] of [
    ['factory/config.json', 'clarify', { enabled: 'yes' }],
    ['factory/config.json', 'issue_comments', { from: 'everyone' }],
    ['factory/config.json', 'memory', true],
    ['factory/config.json', 'code_index', { enabled: true, extra: 1 }],
  ]) {
    test(`team ${key}: ${JSON.stringify(value)} is refused naming ${where} and the key`, () => {
      assert.throws(() => read(rootWith({ [key]: value }), homeWith()), (e) => e instanceof Refused && e.message.startsWith(`${where}: ${key}`));
    });
  }

  test('a bad value in config.local.json is refused naming the file and the key', () => {
    const root = plainRoot();
    writeLocal(root, { issue_comments: { answers_needs_info: 'nobody' } });
    assert.throws(() => read(root, homeWith()), (e) => e instanceof Refused && e.message.startsWith('config.local.json: issue_comments'));
    assert.throws(() => validateLocal(teamConfig(), { memory: { enabled: 1 } }), (e) => e instanceof Refused && e.message.startsWith('config.local.json: memory'));
    assert.doesNotThrow(() => validateLocal(teamConfig(), { clarify: { enabled: true }, issue_comments: { from: 'team' } }));
  });

  test('a bad value in ~/.eminzo/config.json is refused naming the file and the key', () => {
    assert.throws(() => read(plainRoot(), homeWith({ memory: { enabled: 'on' } })), (e) => e instanceof Refused && e.message.startsWith('~/.eminzo/config.json: memory'));
  });

  test('a broken home config is refused by capabilities only; the team and local layers still resolve without it', () => {
    const home = homeWith('{ not json');
    assert.throws(() => read(plainRoot(), home), (e) => e instanceof Refused && e.message.startsWith('~/.eminzo/config.json: '));
    // Nothing else reads capabilities from the home file: the sync key reader ignores them.
    assert.doesNotThrow(() => readCapabilities({ root: plainRoot(), env: { HOME: homeWith() } }));
  });

  test('without HOME the home folder falls back to USERPROFILE', () => {
    const home = homeWith({ code_index: { enabled: true } });
    const got = readCapabilities({ root: plainRoot(), env: { USERPROFILE: home } });
    assert.deepEqual(lean(got.code_index), { enabled: true, source: 'home' });
  });

  test('without a repository (root null) only the home layer applies', () => {
    const got = readCapabilities({ root: null, env: { HOME: homeWith({ memory: { enabled: true } }) } });
    assert.deepEqual(lean(got.memory), { enabled: true, source: 'home' });
  });

  test('a config.local.json that is tracked by git is ignored, like every other local key', () => {
    const root = plainRoot();
    writeLocal(root, { memory: { enabled: true } });
    const got = readCapabilities({ root, env: { HOME: homeWith() }, tracked: () => true, warn: () => {} });
    assert.deepEqual(lean(got.memory), { enabled: false, source: 'default' });
  });

  test('capabilitiesText prints each value with its source', () => {
    const text = capabilitiesText(resolveCapabilities({ home: { memory: { enabled: true } }, team: null, local: null }));
    assert.match(text, /^memory\.enabled true home$/m);
    assert.match(text, /^clarify\.enabled true default$/m);
    assert.match(text, /^issue_comments\.from author default$/m);
  });

  test('job capabilities [--json] prints the layers and writes nothing; the config template is not touched', async () => {
    const t = setup();
    const home = homeWith({ clarify: { enabled: true } });
    t.env.HOME = home;
    t.local({ code_index: { enabled: true } });
    const text = ok(await t.job('capabilities'));
    assert.match(text, /^clarify\.enabled true home$/m);
    assert.match(text, /^code_index\.enabled true local$/m);
    const json = JSON.parse(ok(await t.job('capabilities', '--json')));
    assert.deepEqual(json.memory, { enabled: false, source: 'default', sources: { enabled: 'default' } });
    assert.equal((await t.job('capabilities', '--bogus')).status, 2);
  });

  test('job capabilities outside a git repository and without FACTORY_ROOT still answers from the home layer', async () => {
    const t = setup();
    const outside = tempDir('caps-outside-');
    t.env.HOME = homeWith({ memory: { enabled: true } });
    delete t.env.FACTORY_ROOT;
    t.env.GIT_CEILING_DIRECTORIES = join(outside, '..');
    const res = await runAsync(join(repo, 'factory/bin/job'), ['capabilities'], { cwd: outside, env: t.env });
    assert.equal(ok(res).match(/^memory\.enabled true home$/m)?.length, 1, res.stdout + res.stderr);
  });
});
