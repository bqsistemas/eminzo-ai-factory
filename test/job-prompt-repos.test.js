// The worker prompt of a multi-repository job lists every repository (`Repo` lines in plan order), says who opens the pull
// requests and, once the reviewers are routed, which repositories each lens reads. `job <id> building <name>` only says which
// repository the builder is on. A job with one repository prints none of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, SPEC, ok, refused, setup } from './helpers/repos-job.js';

const lines = (text) => text.split('\n');

function built(options) {
  const t = setup(options);
  ok(t.job(ID, 'to', 'build'));
  return t;
}

test('a multi-repository prompt lists the repositories in plan order with worktree, branch, base, remote, checks and ACs', () => {
  const t = built();
  const out = lines(ok(t.job(ID, 'prompt')));
  const at = out.indexOf('Repositories: 3 (build them in this order; each has its own worktree and branch)');
  assert.ok(at > 0, out.join('\n'));
  assert.equal(out[at + 1], `Repo 1: api | provides | worktree ${t.wt('api')} | branch factory/${ID} | base origin/main | push origin | checks: its factory | AC-1, AC-2`);
  assert.equal(out[at + 2], `Repo 2: docs | consumes | worktree ${t.wt('docs')} | branch factory/${ID} | base origin/main | push origin | checks: generated, no tests detected | AC-3`);
  assert.equal(out[at + 3], `Repo 3: ${MAIN} (this repository) | consumes | worktree ${t.worktree} | branch factory/${ID} | base origin/main | push origin | checks: factory/checks.sh | AC-4`);
  assert.equal(out[at + 4], 'Pull requests: the engine opens and links them; push every branch and never run gh pr create');
  assert.match(out[at + 5], /^Review scope: code=/, 'the reviewers are routed per repository when the build starts');
  assert.equal(out.length, at + 6);
  assert.equal(out.some((l) => l.startsWith('Worktree: ')), true, 'the Worktree, Base and Base branch lines stay the main repository\'s');
  assert.ok(out.includes(`Worktree: ${t.worktree}`));
  assert.ok(out.includes('Base: origin/main'));
});

test('the Repo lines come after the review lines', () => {
  const t = built();
  t.patch((j) => { j.reviews = { code: 'pending' }; });
  const out = lines(ok(t.job(ID, 'prompt')));
  assert.ok(out.findIndex((l) => l.startsWith('Review lenses:')) < out.findIndex((l) => l.startsWith('Repositories:')));
});

test('a repository with a detected stack says so; a merged one is marked and left alone', () => {
  const t = built({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs', options: { files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) } } }] });
  t.patch((j) => { Object.assign(j.repos.find((r) => r.name === 'docs'), { merged: true, pr: 23 }); });
  const out = lines(ok(t.job(ID, 'prompt')));
  const docs = out.find((l) => l.startsWith('Repo 2: '));
  assert.match(docs, /checks: generated, node tests/);
  assert.ok(docs.endsWith(' | merged #23: do not change'), docs);
});

test('the Review scope line is printed when the job has one', () => {
  const t = built();
  t.patch((j) => { j.review_scope = { code: ['api', 'docs', MAIN], security: ['api'], ui: [MAIN] }; });
  const out = lines(ok(t.job(ID, 'prompt')));
  assert.equal(out.at(-1), `Review scope: code=api,docs,${MAIN}; security=api; ui=${MAIN}`);
});

test('a job with one repository prints no Repo, Pull requests or Review scope line', () => {
  const spec = `${SPEC.split('## Repositories')[0]}## Repositories\n1. ${MAIN}: independent; everything\n\n## Acceptance criteria\n- AC-1: it works.\n`;
  const t = built({ spec });
  const text = ok(t.job(ID, 'prompt'));
  assert.doesNotMatch(text, /^(Repositories|Repo \d|Pull requests|Review scope)/m);
});

test('building records the repository the builder is on, shows it and keeps the stage', () => {
  const t = built();
  assert.equal(ok(t.job(ID, 'building', 'docs')), `${ID} building docs`);
  const job = t.json();
  assert.equal(job.stage, 'build');
  assert.equal(job.building.repo, 'docs');
  assert.match(job.building.at, /^\d{4}-\d\d-\d\dT/);
  ok(t.job(ID, 'building', 'DOCS'));
  assert.equal(t.json().building.repo, 'docs', 'names match in any case and are stored as the plan writes them');
});

test('building refuses a name that is not in repos, a stage other than build and a job with one repository', () => {
  const t = built();
  const before = t.raw();
  refused(t.job(ID, 'building', 'nowhere'), /nowhere is not a repository of this job \(api, docs, tienda-web\)/);
  assert.equal(t.raw(), before);
  t.patch((j) => { j.stage = 'gate'; });
  const gate = t.raw();
  refused(t.job(ID, 'building', 'docs'), /gate, not build/);
  assert.equal(t.raw(), gate);
  const spec = `${SPEC.split('## Repositories')[0]}## Repositories\n1. ${MAIN}: independent; everything\n\n## Acceptance criteria\n- AC-1: it works.\n`;
  const one = built({ spec });
  refused(one.job(ID, 'building', MAIN), /one repository/);
});

test('building refuses a job made by the delegating engine, with the cleanup text and nothing written', () => {
  const t = built();
  t.patch((j) => { j.delegations = [{ repo: 'acme/api' }]; });
  const before = t.raw();
  refused(t.job(ID, 'building', 'docs'), /no longer exist; nothing was changed/);
  assert.equal(t.raw(), before);
});

test('building is cleared when the build moves to the gate', () => {
  const t = built();
  ok(t.job(ID, 'building', 'docs'));
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n## Spec deviations\nnone\n');
  for (const name of ['api', 'docs']) assert.equal(spawnSync('git', ['push', '-q', '-u', 'origin', `factory/${ID}`], { cwd: t.wt(name), env: t.env }).status, 0);
  const list = JSON.stringify([{ number: 5, isCrossRepository: false, headRepositoryOwner: { login: 'acme' }, headRefName: `factory/${ID}` }]);
  ok(t.jobWith({ FAKE_PR_LIST: list }, ID, 'to', 'gate'));
  const job = t.json();
  assert.equal(job.stage, 'gate');
  assert.equal('building' in job, false);
});
