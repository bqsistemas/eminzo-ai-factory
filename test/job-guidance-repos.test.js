// The guidance snapshot of a job with several repositories: each repository is pinned once, when it first becomes known
// (intake names it, or the plan adds it), and a repository already pinned keeps its commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, SPEC, git, ok, setup } from './helpers/repos-job.js';

const INTAKE = (repos) => `ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\n\n## Scope\nThe history.\n\n## Repositories\n${repos}\n\n## Reason\nClear.\n`;
const GUIDES = { 'CLAUDE.md': '# Rules\n', 'README.md': '# r\n' };

function atIntake(options) {
  const t = setup({ stage: 'intake', ...options });
  t.patch((j) => { delete j.intake; delete j.agents; delete j.models; });
  return t;
}
const intake = (t, repos) => {
  writeFileSync(join(t.jobDir, 'intake.md'), INTAKE(repos));
  return t.job(ID, 'to', 'spec');
};
const map = (t) => readFileSync(join(t.jobDir, 'guidance.md'), 'utf8');

test('intake naming related repositories pins them with the main one, and a missing checkout is listed as missing', () => {
  const t = atIntake({ related: [{ name: 'api', options: { files: GUIDES } }, { name: 'docs' }, { name: 'ghost', options: { skip: true } }] });
  ok(intake(t, '- api: change\n- docs: read\n- ghost: read'));
  const { guidance } = t.json();
  assert.deepEqual(guidance.repos.map((r) => r.name), [MAIN, 'api', 'docs', 'ghost']);
  assert.equal(guidance.repos[3].missing, true);
  assert.equal(guidance.repos[1].sha, git(t.checkout('api'), 'rev-parse', 'origin/main'));
  assert.equal(guidance.sha, guidance.repos[0].sha);
  assert.match(map(t), /^## api\nPinned: origin\/main @ [0-9a-f]{12} \(fetched\)\nRoot instructions \(always read\): guidance\/api\/CLAUDE.md/m);
  assert.match(map(t), /^## ghost\nNot pinned: no local checkout of this repository/m);
  assert.ok(existsSync(join(t.jobDir, 'guidance/api/CLAUDE.md')));
});

test('a repository the plan adds is pinned at build, and the earlier pins keep their commit', () => {
  const t = atIntake({ related: [{ name: 'api', options: { files: GUIDES } }, { name: 'docs', options: { files: GUIDES } }] });
  ok(intake(t, '- api: change'));
  const before = t.json().guidance;
  assert.deepEqual(before.repos.map((r) => r.name), [MAIN, 'api']);
  // api moves on its remote after the pin; the plan then adds docs.
  writeFileSync(join(t.checkout('api'), 'CLAUDE.md'), '# Moved\n');
  git(t.checkout('api'), 'commit', '-qam', 'move');
  git(t.checkout('api'), 'push', '-q', join(t.shared, 'origins/acme/api.git'), 'main');
  const sha256 = createHash('sha256').update(SPEC).digest('hex');
  t.patch((j) => { j.stage = 'spec-review'; j.spec_posted = { sha256, at: new Date().toISOString() }; j.spec_approval = { sha256, by: 'alice', at: new Date().toISOString() }; });
  writeFileSync(join(t.jobDir, 'spec.md'), SPEC);
  ok(t.job(ID, 'to', 'build'));
  const after = t.json().guidance;
  assert.deepEqual(after.repos.map((r) => r.name), [MAIN, 'api', 'docs']);
  assert.deepEqual(after.repos[0], before.repos[0]);
  assert.deepEqual(after.repos[1], before.repos[1], 'api keeps its pinned commit');
  assert.equal(readFileSync(join(t.jobDir, 'guidance/api/CLAUDE.md'), 'utf8'), '# Rules\n');
  assert.equal(after.repos[2].sha, git(t.checkout('docs'), 'rev-parse', 'origin/main'));
  assert.match(map(t), /^## docs$/m);
  assert.match(map(t), /^## api$/m);
});

test('a job that names no other repository keeps one pin and no repos list', () => {
  const t = atIntake({});
  ok(intake(t, ''));
  assert.ok(t.json().guidance.sha);
  assert.equal(t.json().guidance.repos, undefined);
});

test('a job without guidance (older engine, or a failed pin) is not pinned later at build', () => {
  const t = setup({ related: [{ name: 'api', options: { files: GUIDES } }, { name: 'docs' }] });
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().guidance, undefined);
  assert.equal(existsSync(join(t.jobDir, 'guidance.md')), false);
});
