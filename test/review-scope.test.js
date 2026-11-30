// Review routing of a job of several repositories: the surfaces of every repository join the job's, `review_scope` says which
// repositories each lens reviews, and a carried lens reruns when any repository in its scope changed since its previous head.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, SPEC, git, ok, setup } from './helpers/repos-job.js';

const names = (j) => Object.fromEntries(Object.entries(j.review_scope).map(([lens, list]) => [lens, [...list]]));

test('the surfaces of every repository are routed and each lens gets the repositories that need it', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  const job = t.json();
  // api says security, docs says nothing (intake's ui), the main repository says ui
  assert.deepEqual(Object.keys(job.agents.reviewers).sort(), ['code', 'security', 'ui']);
  assert.deepEqual(names(job), { code: ['api', 'docs', MAIN], security: ['api'], ui: ['docs', MAIN] });
  assert.equal(job.models.reviewers.security, job.agents.reviewers.security);
  assert.match(ok(t.job(ID, 'prompt')), /^Review scope: code=api,docs,tienda-web; ui=docs,tienda-web; security=api$/m);
});

test('the union only widens: a lens already routed keeps its model', () => {
  const t = setup();
  t.patch((j) => { j.agents.reviewers.code = 'haiku'; });
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().agents.reviewers.code, 'haiku');
});

test('a lens that no repository calls for reviews all of them', () => {
  const spec = SPEC.replace('; surfaces: security', '; surfaces: none').replace(`; surfaces: ui`, '; surfaces: none').replace('document the payment history', 'document the payment history; surfaces: none');
  const t = setup({ spec });
  t.patch((j) => { j.agents.reviewers.ui = 'sonnet'; });
  ok(t.job(ID, 'to', 'build'));
  assert.deepEqual(names(t.json()).ui, ['api', 'docs', MAIN]);
});

test('a plan of one repository has no review_scope', () => {
  const t = setup({ spec: '# Spec\n\n## Goal\nx\n\n## Acceptance criteria\n- AC-1: y\n' });
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().review_scope, undefined);
});

/** A job at gate in round 2 whose round 1 reviewed every lens at the recorded heads; `change` commits in the given repositories. */
function atRoundTwo(change) {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  const trees = { api: t.wt('api'), docs: t.wt('docs'), [MAIN]: t.worktree };
  t.patch((j) => {
    j.stage = 'gate';
    j.round = 2;
    j.gate = 'pending';
    j.round_heads = { 1: git(t.worktree, 'rev-parse', 'HEAD') };
    for (const r of j.repos) if (!r.main) r.heads = { 1: git(trees[r.name], 'rev-parse', 'HEAD') };
  });
  for (const [name, dir] of Object.entries(trees)) {
    if (!change.includes(name)) continue;
    writeFileSync(join(dir, 'round2.txt'), 'x\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'round 2');
  }
  mkdirSync(join(t.jobDir, 'round-1'), { recursive: true });
  mkdirSync(join(t.jobDir, 'round-2'), { recursive: true });
  for (const lens of ['code', 'security', 'ui']) writeFileSync(join(t.jobDir, `round-1/review-${lens}.md`), 'VERDICT: PASS\n');
  writeFileSync(join(t.jobDir, 'round-2/checks.md'), 'GATE: PASS\n');
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n## Spec deviations\nNone\n');
  return t;
}

test('a carried lens stays carried while no repository in its scope changed', () => {
  const t = atRoundTwo(['api']); // ui reviews docs and the main repository only
  ok(t.job(ID, 'to', 'review'));
  const job = t.json();
  assert.deepEqual(Object.keys(job.reviews).sort(), ['code', 'security'], 'code and security always rerun');
  assert.deepEqual(job.carried, { ui: { verdict: 'PASS', round: 1 } });
});

test('a carried lens reruns when any repository in its scope changed, a docs-only file included', () => {
  const t = atRoundTwo(['docs']);
  ok(t.job(ID, 'to', 'review'));
  const job = t.json();
  assert.deepEqual(Object.keys(job.reviews).sort(), ['code', 'security', 'ui']);
  assert.equal(job.carried, undefined);
});

test('a repository whose previous head is unknown counts as changed', () => {
  const t = atRoundTwo([]);
  t.patch((j) => { delete j.repos.find((r) => r.name === 'docs').heads; });
  ok(t.job(ID, 'to', 'review'));
  assert.ok('ui' in t.json().reviews);
});

test('the prompt of a round names the lenses that run and the ones carried', () => {
  const t = atRoundTwo(['api']);
  const prompt = ok(t.job(ID, 'prompt'));
  assert.match(prompt, /^Review lenses: code, security$/m);
  assert.match(prompt, /^Carried: ui from R1$/m);
});
