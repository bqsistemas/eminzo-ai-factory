// What the installer's Welcome screen reports about this machine: Claude Code, Codex, git, gh, Node and eminzo's own files.
// Probing never throws, runs in parallel and has one total time budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { detectEnvironment, filesSummary } from '../cli/src/tui/detect.js';
import { tempDir } from './helpers/tmp.js';

const home = () => { const h = join(tempDir('eminzo-detect-'), 'home'); mkdirSync(h, { recursive: true }); return h; };
const present = (...names) => (bin) => (names.includes(bin) ? `/bin/${bin}` : null);
const ok = (stdout) => async () => ({ ok: true, stdout });

/** A `run` that answers per command line. */
const script = (table) => async (file, args) => {
  const key = `${file.split('/').pop()} ${args.join(' ')}`;
  const answer = table[key];
  if (answer === undefined) return { ok: false, error: { code: 'ENOENT' } };
  return typeof answer === 'function' ? answer() : answer;
};

test('everything present: versions from --version, gh signed in, Node supported', async () => {
  const run = script({
    'claude --version': { ok: true, stdout: '2.1.4 (Claude Code)\n' },
    'codex --version': { ok: true, stdout: 'codex-cli 0.46.0\n' },
    'git --version': { ok: true, stdout: 'git version 2.50.1\n' },
    'gh auth status': { ok: true, stdout: 'Logged in' },
  });
  const r = await detectEnvironment({ home: home(), env: {}, run, onPath: present('claude', 'codex'), nodeVersion: '22.14.0' });
  assert.deepEqual(r.runtimes.claude, { found: true, version: '2.1.4' });
  assert.deepEqual(r.runtimes.codex, { found: true, version: '0.46.0' });
  assert.deepEqual(r.git, { found: true, version: '2.50.1' });
  assert.deepEqual(r.gh, { found: true, signedIn: true });
  assert.deepEqual(r.node, { version: '22.14.0', ok: true });
});

test('missing binaries are not found; a config folder alone counts as detected (without a version)', async () => {
  const h = home();
  mkdirSync(join(h, '.codex'));
  const r = await detectEnvironment({ home: h, env: {}, run: script({}), onPath: present(), nodeVersion: '22.14.0' });
  assert.deepEqual(r.runtimes.claude, { found: false, version: null });
  assert.deepEqual(r.runtimes.codex, { found: true, version: null });
  assert.deepEqual(r.git, { found: false, version: null });
  assert.deepEqual(r.gh, { found: false, signedIn: false });
});

test('gh installed but not signed in; an old Node is flagged', async () => {
  const run = script({ 'gh auth status': { ok: false, stdout: '', error: { code: 1 } } });
  const r = await detectEnvironment({ home: home(), env: {}, run, onPath: present(), nodeVersion: '20.11.0' });
  assert.deepEqual(r.gh, { found: true, signedIn: false });
  assert.equal(r.node.ok, false);
});

test('FACTORY_GH names the gh binary, as in eminzo doctor', async () => {
  const seen = [];
  const run = async (file, args) => { seen.push(file); return { ok: true, stdout: '' }; };
  await detectEnvironment({ home: home(), env: { FACTORY_GH: '/opt/fake-gh' }, run, onPath: present(), nodeVersion: '22.14.0' });
  assert.ok(seen.includes('/opt/fake-gh'));
});

test('a probe that never answers cannot hold the screen: the budget ends it, the rest is kept', async () => {
  const hang = () => new Promise(() => {});
  const run = script({ 'git --version': { ok: true, stdout: 'git version 2.50.1' }, 'claude --version': hang, 'gh auth status': hang });
  const t0 = Date.now();
  const r = await detectEnvironment({ home: home(), env: {}, run, onPath: present('claude'), budgetMs: 60, nodeVersion: '22.14.0' });
  assert.ok(Date.now() - t0 < 500, 'returned within the budget');
  assert.deepEqual(r.runtimes.claude, { found: true, version: null }, 'found on the PATH, version unknown');
  assert.equal(r.git.version, '2.50.1');
  assert.equal(r.gh.signedIn, false);
});

test('a probe that throws, or prints escape codes, never throws out of detection or reaches the screen', async () => {
  const run = async (file) => {
    if (file.endsWith('claude')) throw new Error('spawn exploded');
    return { ok: true, stdout: '\u001b]52;c;eA==\u0007 2.0.1 \u001b[2J' };
  };
  const r = await detectEnvironment({ home: home(), env: {}, run, onPath: present('claude', 'codex'), nodeVersion: '22.14.0' });
  assert.deepEqual(r.runtimes.claude, { found: true, version: null });
  assert.equal(r.runtimes.codex.version, '2.0.1');
  assert.ok(!JSON.stringify(r).includes('\u001b'));
  const none = await detectEnvironment({ home: home(), env: {}, run: async () => 'not an object', onPath: () => { throw new Error('x'); }, nodeVersion: '22.14.0' });
  assert.equal(none.runtimes.claude.found, false);
});

test('filesSummary: what the plan would write, and what it would skip', () => {
  assert.deepEqual(filesSummary([{ action: 'same' }, { action: 'same' }]), { write: 0, skipped: 0, state: 'up-to-date' });
  assert.deepEqual(filesSummary([{ action: 'create' }, { action: 'update' }, { action: 'same' }]), { write: 2, skipped: 0, state: 'to-update' });
  assert.deepEqual(filesSummary([{ action: 'create' }, { action: 'create' }]), { write: 2, skipped: 0, state: 'new' });
  assert.deepEqual(filesSummary([{ action: 'skip' }, { action: 'same' }]), { write: 0, skipped: 1, state: 'skipped' });
  assert.equal(filesSummary([]).state, 'unknown');
});

test('onUpdate gets a snapshot as each probe answers, so a slow probe does not hold back the others', async () => {
  const hang = () => new Promise(() => {});
  const run = script({ 'git --version': { ok: true, stdout: 'git version 2.50.1' }, 'gh auth status': hang });
  const seen = [];
  await detectEnvironment({ home: home(), env: {}, run, onPath: present('claude'), budgetMs: 80, nodeVersion: '22.14.0', onUpdate: (snap) => seen.push(snap) });
  assert.ok(seen.length >= 2);
  assert.equal(seen.at(-1).git.version, '2.50.1');
  assert.equal(seen.some((s) => s.runtimes.claude.found), true, 'the runtimes were reported before the budget ended');
  const first = seen[0];
  first.git.found = 'mutated';
  assert.notEqual(seen.at(-1).git.found, 'mutated', 'each snapshot is a copy');
});

test('git and gh start unknown; a probe that never answers ends unknown, not "not found"', async () => {
  const hang = () => new Promise(() => {});
  const seen = [];
  const r = await detectEnvironment({ home: home(), env: {}, run: script({ 'git --version': hang, 'gh auth status': hang }), onPath: present(), budgetMs: 50, nodeVersion: '22.14.0', onUpdate: (s) => seen.push(s) });
  assert.equal(r.git.found, null);
  assert.equal(r.gh.found, null);
  assert.equal(r.complete, true);
  assert.ok(seen.every((s) => s.complete === false && s.git.found === null), 'while it runs, nothing is claimed');
  const slow = await detectEnvironment({ home: home(), env: {}, run: script({ 'git --version': { ok: true, stdout: 'git version 2.50.1' }, 'gh auth status': hang }), onPath: present(), budgetMs: 50, nodeVersion: '22.14.0' });
  assert.deepEqual(slow.gh, { found: null, signedIn: false });
  assert.equal(slow.git.found, true);
});
