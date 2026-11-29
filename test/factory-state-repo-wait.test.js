// Related repositories phase 5: a job that waits for an issue of another repository is not waiting for a person. Its waiting kind
// is `repo` (never `approve-spec`, even parked at spec-review) and it is counted apart, like a job held by a broken base.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import { jobView, waitingFor } from '../factory/lib/state/jobs.js';
import { changesSince, jobByRef, overview, waitingOnPeople } from '../factory/lib/state/queries.js';
import { fixtureJobs, stateFixture } from './helpers/factory-state-fixture.js';

const NOW = Date.parse('2026-11-12T15:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3_600_000).toISOString();
const ids = (list) => list.map((j) => j.id);
const wait = (extra = {}) => ({ repo: 'acme/api', issue: 74, condition: 'pr_merged', since: ago(2), last_activity: ago(1), state: 'waiting', reason: null, ...extra });
const base = { lane: 'normal', round: 0, max_rounds: 3, provider: 'claude', pr: null, gate: null, reviews: {}, history: [], intake: { decision: 'ACCEPT', risk: 'low', surfaces: [], size: 's' }, started: ago(3), updated: ago(1), cost_usd: 0, cost_status: 'available' };

const fixture = stateFixture({
  now: NOW,
  jobs: {
    ...fixtureJobs(NOW),
    '180-origin': { job: { ...base, issue: 180, title: 'List the things', stage: 'spec-review', note: 'waits for acme/api#74', spec_approval: { by: 'ana', at: ago(2), sha256: 'a'.repeat(64) }, repo_wait: [wait()] }, files: {} },
    '181-part': { job: { ...base, issue: 181, title: 'Things endpoint', stage: 'spec', note: 'waits for acme/docs#4', repo_wait: [wait({ repo: 'acme/docs', issue: 4, since: ago(5) })] }, files: {} },
    '182-failed': { job: { ...base, issue: 182, title: 'Failed wait', stage: 'needs-human', parked_from: 'spec-review', note: 'acme/api#9 was closed without a merged pull request', repo_wait: [wait({ issue: 9, state: 'failed' })] }, files: {} },
    '183-done': { job: { ...base, issue: 183, title: 'Ended wait', stage: 'build', repo_wait: [wait({ state: 'satisfied' })] }, files: {} },
  },
});
const { root } = fixture;
const plain = stateFixture({ now: NOW });

test('waitingFor: a parked or running job that waits for another repository has the kind repo, with what it waits for', () => {
  const origin = waitingFor({ ...base, stage: 'spec-review', note: 'n', spec_approval: { by: 'ana', at: ago(2), sha256: 'a'.repeat(64) }, repo_wait: [wait()] });
  assert.deepEqual(origin, { kind: 'repo', reason: 'n', since: ago(2), repos: ['acme/api#74'] });
  const part = waitingFor({ ...base, stage: 'spec', repo_wait: [wait({ since: ago(9) }), wait({ repo: 'acme/docs', issue: 4 })] });
  assert.equal(part.kind, 'repo');
  assert.equal(part.since, ago(9), 'the oldest wait');
  assert.deepEqual(part.repos, ['acme/api#74', 'acme/docs#4']);
});

test('waitingFor: an approved origin job at spec-review is not approve-spec while it waits, and is again when nothing waits', () => {
  const approval = { by: 'ana', at: ago(2), sha256: 'a'.repeat(64) };
  assert.equal(waitingFor({ ...base, stage: 'spec-review', spec_approval: approval, repo_wait: [wait()] }).kind, 'repo');
  assert.equal(waitingFor({ ...base, stage: 'spec-review', spec_approval: approval, repo_wait: [wait({ state: 'satisfied' })] }).kind, 'approve-spec');
  assert.equal(waitingFor({ ...base, stage: 'spec-review' }).kind, 'approve-spec');
});

test('waitingFor: an unapproved spec-review stays approve-spec even when the job already has waits (a delegated part, a recomputed wait)', () => {
  const unapproved = waitingFor({ ...base, stage: 'spec-review', note: 'waiting for spec review', repo_wait: [wait()] });
  assert.equal(unapproved.kind, 'approve-spec');
  assert.equal(unapproved.reason, 'waiting for spec review');
  assert.equal('repos' in unapproved, false);
  // any other stage with a wait is not about an approval
  assert.equal(waitingFor({ ...base, stage: 'spec', repo_wait: [wait()] }).kind, 'repo');
  assert.equal(waitingFor({ ...base, stage: 'intake', repo_wait: [wait()] }).kind, 'repo');
});

test('waitingFor: a failed wait is a decision for a person (needs-human), a satisfied one waits for nobody', () => {
  assert.equal(waitingFor({ ...base, stage: 'needs-human', repo_wait: [wait({ state: 'failed' })] }).kind, 'decide');
  assert.equal(waitingFor({ ...base, stage: 'build', repo_wait: [wait({ state: 'satisfied' })] }), null);
  assert.equal(waitingFor({ ...base, stage: 'merged', repo_wait: [wait()] }), null);
  assert.equal(waitingFor({ ...base, stage: 'spec', repo_wait: 'broken' }), null);
  assert.equal(waitingFor({ ...base, stage: 'spec', repo_wait: [{ repo: 5, issue: 'x' }, null] }), null);
});

test('overview counts them apart and does not list them as running', () => {
  const o = overview(root, { now: NOW });
  assert.equal(o.waiting_for_repo, 2);
  assert.equal(o.waiting_for_people, overview(plain.root, { now: NOW }).waiting_for_people + 1, 'only the needs-human job is added to the people');
  assert.match(o.summary, /1 job waiting for another repository|2 jobs waiting for another repository/);
  assert.ok(!ids(o.running).includes('181-part'));
  assert.equal(overview(plain.root, { now: NOW }).waiting_for_repo, undefined, 'no key when nothing waits for another repository');
});

test('waitingOnPeople lists them apart with what they wait for, never as approve-spec', () => {
  const w = waitingOnPeople(root, { now: NOW });
  assert.deepEqual(w.waiting_for_repo.map((i) => [i.id, i.kind, i.repos]), [['181-part', 'repo', ['acme/docs#4']], ['180-origin', 'repo', ['acme/api#74']]]);
  assert.ok(!ids(w.items).includes('180-origin') && !ids(w.items).includes('181-part'));
  assert.ok(ids(w.items).includes('182-failed'), 'the failed wait is a decision for a person');
  assert.equal(w.by_kind['approve-spec'], waitingOnPeople(plain.root, { now: NOW }).by_kind['approve-spec']);
  assert.match(w.summary, /waiting for another repository\.$/);
  assert.equal(waitingOnPeople(plain.root, { now: NOW }).waiting_for_repo, undefined);
});

test('changesSince reports them apart', () => {
  const c = changesSince(root, { since: ago(1.5), now: NOW });
  assert.deepEqual(ids(c.waiting_for_repo).sort(), ['180-origin', '181-part']);
  assert.ok(!ids(c.waiting).includes('180-origin'));
  assert.match(c.summary, /2 jobs started waiting for another repository/);
});

test('jobByRef says what a job waits for in plain words', () => {
  const found = jobByRef(root, '180', { now: NOW });
  assert.match(found.summary, /waits for another repository \(acme\/api#74\), not for a person/);
  assert.equal(found.job.waiting.kind, 'repo');
  assert.deepEqual(jobView({ ...base, id: '1-x', stage: 'spec', repo_wait: [wait()] }, NOW).waiting.repos, ['acme/api#74']);
});

test('the dashboard card hides the approve-spec hint only for an approved spec-review that waits (the same rule as waitingFor)', () => {
  const source = readFileSync(new URL('../factory/dashboard.js', import.meta.url), 'utf8');
  const rule = source.match(/const repoWaiting = ([^\n]+)/)?.[1] ?? '';
  assert.match(rule, /repo_wait/);
  assert.match(rule, /spec_approved/, 'a product.json job carries spec_approved');
  assert.match(rule, /spec_approval/, 'an unapproved spec-review still shows approve-spec and revise-spec');
  assert.match(source, /job\.stage === 'spec-review' && !repoWaiting/);
});
