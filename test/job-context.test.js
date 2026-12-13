// The read-only context of related repositories: pinned at the base commit of the remote when intake names them, kept through the
// build entry, moved when a new round starts, and shown to the agents as `Context` lines of the prompt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, SPEC_API, atIntake, git, ok } from './helpers/context-job.js';

const short = (sha) => sha.slice(0, 12);

test('AC-1: the context is the freshly fetched base of the remote, not the local branch, commits or changes', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs' }] });
  const api = t.checkout('api');
  git(api, 'checkout', '-q', '-b', 'wip');
  writeFileSync(join(api, 'LOCAL.md'), 'local only\n');
  git(api, 'add', '-A');
  git(api, 'commit', '-qm', 'local');
  writeFileSync(join(api, 'README.md'), 'edited, not committed\n');
  t.advance('docs'); // docs moved on its remote since the checkout was last fetched
  ok(t.toSpec('- api: read\n- docs: read'));
  const job = t.json();
  const remoteApi = git(api, 'rev-parse', 'origin/main');
  assert.notEqual(git(api, 'rev-parse', 'HEAD'), remoteApi);
  assert.equal(job.context.api.sha, remoteApi);
  assert.equal(job.context.api.sha, job.guidance.repos.find((r) => r.name === 'api').sha);
  assert.equal(job.context.api.ref, 'origin/main');
  assert.equal(job.context.api.fetched, true);
  assert.equal(job.context.docs.sha, git(t.origin('docs'), 'rev-parse', 'main'));
  assert.equal(git(t.ctx('api'), 'rev-parse', 'HEAD'), remoteApi);
  assert.equal(git(t.ctx('api'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  assert.equal(existsSync(join(t.ctx('api'), 'LOCAL.md')), false);
  assert.equal(readFileSync(join(t.ctx('api'), 'README.md'), 'utf8'), '# docs\n');
  assert.equal(git(t.ctx('api'), 'status', '--porcelain'), '');
});

test('AC-1: the base of a related repository with a factory is its factory base, else the default branch of its remote', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: 'develop', extraBranches: ['develop'] } }, { name: 'docs', options: { base: 'trunk' } }] });
  ok(t.toSpec('- api: read\n- docs: read'));
  const { context } = t.json();
  assert.equal(context.api.ref, 'origin/develop');
  assert.equal(context.docs.ref, 'origin/trunk');
});

test('a repository without a usable checkout has no context, and the job goes on', () => {
  const t = atIntake({ related: [{ name: 'api' }, { name: 'ghost', options: { skip: true } }] });
  ok(t.toSpec('- api: read\n- ghost: read'));
  assert.deepEqual(Object.keys(t.json().context), ['api']);
});

test('a job that names no related repository has no context', () => {
  const t = atIntake();
  ok(t.toSpec(''));
  assert.equal(t.json().context, undefined);
  assert.doesNotMatch(t.prompt(), /^Context /m);
});

test('AC-2: when the remote does not answer at a new round, the commit stays at the remote ref already known, with one warning', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs' }] });
  toRound1(t);
  const before = t.json().context.docs.sha;
  const docs = t.checkout('docs');
  writeFileSync(join(docs, 'x.md'), 'x\n');
  git(docs, 'add', '-A');
  git(docs, 'commit', '-qm', 'local only');
  const local = git(docs, 'rev-parse', 'HEAD');
  review(t, 1);
  const res = t.jobWith({ FAKE_GIT_ORIGINS: join(t.dir, 'nowhere') }, ID, 'to', 'build');
  assert.equal(res.status, 0, res.stderr);
  const entry = t.json().context.docs;
  assert.equal(entry.sha, before);
  assert.equal(entry.fetched, false);
  assert.equal(entry.round, 2);
  assert.equal(entry.moved, undefined);
  assert.equal(git(t.ctx('docs'), 'rev-parse', 'HEAD'), before);
  assert.notEqual(local, before);
  assert.equal(res.stderr.split('\n').filter((l) => /^warning:.*context of docs/.test(l)).length, 1, res.stderr);
});

const toRound1 = (t) => {
  ok(t.toSpec('- api: change\n- docs: read'));
  t.approve(SPEC_API);
  ok(t.job(ID, 'to', 'build'));
};
const review = (t, round, verdict = 'CHANGES') => {
  t.patch((j) => { j.stage = 'review'; });
  mkdirSync(join(t.jobDir, `round-${round}`), { recursive: true });
  writeFileSync(join(t.jobDir, `round-${round}/review-code.md`), `VERDICT: ${verdict}\n`);
};

test('AC-3: Context lines name every context repository, and a repository the plan changes loses its context at build', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs' }] });
  const bare = t.job(ID, 'prompt').stdout;
  ok(t.toSpec('- api: change\n- docs: read'));
  const { context } = t.json();
  const during = t.prompt();
  for (const name of ['api', 'docs']) {
    assert.match(during, new RegExp(`^Context ${name}: ${t.ctx(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} at ${short(context[name].sha)} \\(origin/main\\)$`, 'm'));
  }
  assert.ok(during.indexOf('Context api') < during.indexOf('Context docs'), 'in order of name');
  assert.doesNotMatch(bare, /^Context /m);
  t.approve(SPEC_API);
  ok(t.job(ID, 'to', 'build'));
  const after = t.prompt();
  assert.doesNotMatch(after, /^Context api/m);
  assert.match(after, /^Context docs: /m);
  assert.equal(existsSync(t.ctx('api')), false);
  assert.equal(existsSync(t.ctx('docs')), true);
  assert.equal(t.json().context.api, undefined);
  assert.equal(existsSync(t.wt('api')), true);
});

test('AC-5: a new round moves the worktree to the new base commit and says so once; a gate retry does not', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs' }] });
  toRound1(t);
  const first = t.json().context.docs;
  assert.equal(first.round, 1);
  assert.match(t.prompt(), /^Context docs: /m);
  assert.doesNotMatch(t.prompt(), /moved/);
  t.advance('docs');
  const next = git(t.origin('docs'), 'rev-parse', 'main');
  // a gate retry in the same round keeps the commit although the base moved on
  t.patch((j) => { j.stage = 'gate'; j.pr = 5; });
  mkdirSync(join(t.jobDir, 'round-1'), { recursive: true });
  writeFileSync(join(t.jobDir, 'round-1/checks.md'), 'GATE: FAIL\n');
  const retry = t.jobWith({}, ID, 'to', 'build');
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(t.json().round, 1);
  assert.equal(t.json().context.docs.sha, first.sha);
  t.patch((j) => { j.stage = 'build'; });
  review(t, 1);
  ok(t.job(ID, 'to', 'build'));
  const entry = t.json().context.docs;
  assert.equal(entry.sha, next);
  assert.deepEqual(entry.moved, { from: first.sha, round: 2 });
  assert.equal(git(t.ctx('docs'), 'rev-parse', 'HEAD'), next);
  assert.ok(existsSync(join(t.ctx('docs'), 'NEW.md')));
  assert.match(t.prompt(), new RegExp(`^Context docs moved: ${short(first.sha)} → ${short(next)}$`, 'm'));
  review(t, 2);
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().round, 3);
  assert.doesNotMatch(t.prompt(), /moved/);
  assert.equal(t.json().context.docs.sha, next);
});

test('AC-6: a job that ends in rejected or merged leaves no context worktree, and git no longer lists it', () => {
  const t = atIntake({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs' }] });
  toRound1(t);
  assert.ok(existsSync(t.ctx('docs')));
  t.patch((j) => { j.pr = 7; });
  ok(t.jobWith({ FAKE_PR_STATE: 'CLOSED' }, ID, 'to', 'rejected'));
  assert.equal(t.json().stage, 'rejected');
  assert.equal(existsSync(t.ctx('docs')), false);
  assert.doesNotMatch(git(t.checkout('docs'), 'worktree', 'list'), /\.worktrees\/context/);
});
