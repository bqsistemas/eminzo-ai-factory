// The one accessor over a job's repositories (factory/job-repos.js): pure, importable by Node and the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isLegacyCrossRepo, isMultiRepo, jobRepos, mergeOrder, repoStatus } from '../factory/job-repos.js';
import { listKitFiles } from '../cli/src/installer/kit.js';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const single = { id: '001-x', issue: 1, stage: 'build', worktree: '/w/main', branch: 'factory/001-x', pr: 5, gate: 'PASS', round_heads: { 1: 'aaa' }, gated: { round: 1, head: 'aaa' } };
const multi = {
  ...single,
  repos: [
    { name: 'pagos-api', slug: 'acme/pagos-api', role: 'provides', changes: 'x', surfaces: ['security'], acs: ['AC-1'], worktree: '/w/api', branch: 'factory/001-x', pr: 76, gate: 'PASS', merged: false },
    { name: 'docs', slug: 'acme/docs', role: 'consumes', changes: 'y', acs: ['AC-2'], worktree: '/w/docs', pr: 23, gate: 'FAIL', merged: true },
    { name: 'tienda-web', slug: 'acme/tienda-web', main: true, role: 'consumes', changes: 'z', acs: ['AC-3'] },
  ],
  plan: { repositories: [{ name: 'pagos-api' }, { name: 'docs' }, { name: 'tienda-web' }] },
};

test('the module is part of the kit, so lib can import it', () => {
  assert.ok(listKitFiles(root).includes('factory/job-repos.js'));
});

test('jobRepos of a single-repository job is one synthesized main entry from the top level', () => {
  const list = jobRepos(single);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, null);
  assert.equal(list[0].main, true);
  assert.equal(list[0].worktree, '/w/main');
  assert.equal(list[0].branch, 'factory/001-x');
  assert.equal(list[0].pr, 5);
  assert.equal(list[0].gate, 'PASS');
  assert.deepEqual(list[0].heads, { 1: 'aaa' });
  assert.deepEqual(list[0].gated, { round: 1, head: 'aaa' });
  assert.equal(list[0].merged, false);
  assert.equal(jobRepos({ ...single, stage: 'merged' })[0].merged, true);
});

test('jobRepos of a multi-repository job returns the entries in plan order, the main one filled from the top level', () => {
  const list = jobRepos(multi);
  assert.deepEqual(list.map((r) => r.name), ['pagos-api', 'docs', 'tienda-web']);
  const main = list[2];
  assert.equal(main.main, true);
  assert.equal(main.worktree, '/w/main');
  assert.equal(main.pr, 5);
  assert.equal(main.gate, 'PASS');
  assert.deepEqual(main.heads, { 1: 'aaa' });
  assert.equal(main.role, 'consumes');
  assert.equal(list[0].pr, 76);
  assert.equal(list[1].merged, true);
  assert.equal(jobRepos({ ...multi, stage: 'merged' })[2].merged, true);
  assert.equal(multi.repos[2].worktree, undefined, 'the stored entry is not mutated');
});

test('jobRepos at spec-review lists the plan names for display, without dynamic state', () => {
  const list = jobRepos({ id: '1', stage: 'spec-review', plan: { repositories: [{ name: 'a', role: 'provides', changes: 'c' }, { name: 'b', role: 'consumes', changes: 'd' }] } });
  assert.deepEqual(list.map((r) => r.name), ['a', 'b']);
  assert.equal(list[0].pr, undefined);
  assert.equal(list[0].role, 'provides');
});

test('jobRepos of a one-repository plan is the synthesized main entry', () => {
  const list = jobRepos({ ...single, stage: 'spec-review', plan: { repositories: [{ name: 'tienda-web' }] } });
  assert.equal(list.length, 1);
  assert.equal(list[0].worktree, '/w/main');
});

test('isMultiRepo needs two or more entries in repos', () => {
  assert.equal(isMultiRepo(single), false);
  assert.equal(isMultiRepo({ ...single, repos: [multi.repos[2]] }), false);
  assert.equal(isMultiRepo({ ...single, repos: 'x' }), false);
  assert.equal(isMultiRepo(multi), true);
  assert.equal(isMultiRepo(null), false);
});

test('mergeOrder is the plan order with each repository state, the main one last when it consumes', () => {
  const order = mergeOrder(multi);
  assert.deepEqual(order.map((r) => r.name), ['pagos-api', 'docs', 'tienda-web']);
  assert.deepEqual(order.map((r) => r.state), ['open', 'merged', 'open']);
  assert.deepEqual(order.map((r) => r.by), ['person', 'person', 'factory']);
  assert.deepEqual(order.map((r) => r.order), [1, 2, 3]);
  assert.deepEqual(mergeOrder(single), []);
});

test('mergeOrder: with auto_merge off a person merges the main repository too', () => {
  assert.equal(mergeOrder(multi, { autoMerge: false })[2].by, 'person');
});

test('mergeOrder: the main repository merges at its own place when it provides', () => {
  const job = { ...multi, repos: [multi.repos[2], multi.repos[0], multi.repos[1]] };
  assert.deepEqual(mergeOrder(job).map((r) => r.name), ['tienda-web', 'pagos-api', 'docs']);
  assert.equal(mergeOrder(job)[0].by, 'factory');
});

test('repoStatus gives a tone, a word and the pull request for a repository', () => {
  const s = repoStatus(multi, jobRepos(multi)[0], {});
  assert.equal(s.pr, 76);
  assert.equal(typeof s.tone, 'string');
  assert.equal(typeof s.word, 'string');
  assert.equal(repoStatus(multi, jobRepos(multi)[1], {}).word, 'merged');
  assert.equal(repoStatus({ ...multi, stage: 'gate' }, jobRepos(multi)[0], {}).word, 'checks pass');
  assert.equal(repoStatus({ ...multi, stage: 'build', building: { repo: 'pagos-api' } }, jobRepos(multi)[0], {}).word, 'building');
});

test('isLegacyCrossRepo is true for any key an older engine wrote and false otherwise', () => {
  assert.equal(isLegacyCrossRepo(single), false);
  assert.equal(isLegacyCrossRepo(multi), false);
  assert.equal(isLegacyCrossRepo(null), false);
  for (const [key, value] of [['delegations', [{ repo: 'a' }]], ['hosted', { repo: 'a' }], ['repo_wait', { on: 'a' }], ['repo_waits', [{ on: 'a' }]], ['origin', { repo: 'a', issue: 1 }], ['origin_unverified', true]]) {
    assert.equal(isLegacyCrossRepo({ ...single, [key]: value }), true, key);
  }
  for (const empty of [null, undefined, [], {}, false, '']) {
    assert.equal(isLegacyCrossRepo({ ...single, delegations: empty, hosted: empty, repo_wait: empty, repo_waits: empty, origin: empty, origin_unverified: empty }), false);
  }
});
