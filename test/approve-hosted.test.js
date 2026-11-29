// Related repositories phase 6 (part B): the deterministic approver on a hosted job. Its branch lives in the related repository, so
// git runs in the hosted worktree against the related default branch; the protected tests, denied paths and manifests of the MAIN
// repository do not apply to it. Real git, fake gh.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { HID, hostedAt } from './helpers/hosted-job.js';
import { repo } from './helpers/delegation-harness.js';
import { git } from './helpers/hosted-checkout.js';

const SPEC = '# Spec: docs\n\n## Goal\nDocument it.\n\n## Design\n- `docs/guide.md`: the guide\n\n## Acceptance criteria\n- AC-1: documented.\n';
const MANIFEST = JSON.stringify({ name: 'docs', dependencies: {}, scripts: { test: 'echo hi' } }, null, 2);
const FILES = { 'package.json': MANIFEST, 'README.md': '# docs\n' };

/** A hosted job at approve with a PASS gate and a PASS code review, one commit on its branch. */
function atApprove({ commit = { 'docs/guide.md': 'guide\n' }, spec = SPEC, team = {}, files = FILES } = {}) {
  const h = hostedAt({ stage: 'approve', files, team });
  h.write('spec.md', spec);
  h.write('round-1/checks.md', 'GATE: PASS\n');
  h.write('round-1/review-code.md', 'VERDICT: PASS\n');
  h.commit(commit);
  h.patch((j) => {
    j.gate = 'PASS';
    j.agents = { builder: 'opus', reviewers: { code: 'sonnet' } };
    j.reviews = { code: 'PASS' };
    j.round_heads = { 1: git(h.wt, 'rev-parse', 'HEAD') };
  });
  h.approve = () => spawnSync('sh', [join(repo, 'factory/bin/approve'), HID], { encoding: 'utf8', cwd: h.t.root, env: h.t.env });
  return h;
}

describe('approve.js on a hosted job', () => {
  test('approves a clean in-scope branch of the related repository, recording the head read in the hosted worktree', () => {
    const h = atApprove();
    const res = h.approve();
    assert.equal(res.stdout.trim(), 'approve', `${res.stdout}\n${res.stderr}`);
    assert.match(h.read('decision.md'), /^APPROVE\b/);
    assert.deepEqual(h.hjob().approval.by, 'script');
    assert.equal(h.hjob().approval.head, git(h.wt, 'rev-parse', 'HEAD'));
  });

  test('the protected tests and the engine and execution-surface paths of this repository do not raise judgment flags', () => {
    const h = atApprove({
      team: { protected_tests: ['docs/guide.md'] },
      spec: SPEC.replace('- `docs/guide.md`: the guide', '- `docs/guide.md`: the guide\n- `webpack.config.js`: build\n- `factory/lib/x.js`: a file'),
      commit: { 'docs/guide.md': 'guide\n', 'webpack.config.js': 'x\n', 'factory/lib/x.js': 'x\n' },
    });
    const res = h.approve();
    assert.equal(res.stdout.trim(), 'approve', `${res.stdout}\n${res.stderr}`);
  });

  test('a changed dependency manifest or lockfile of the related repository still needs a person', () => {
    const h = atApprove({
      spec: SPEC.replace('- `docs/guide.md`: the guide', '- `docs/guide.md`: the guide\n- `package.json`: a script\n- `package-lock.json`: lock'),
      commit: { 'docs/guide.md': 'guide\n', 'package.json': MANIFEST.replace('echo hi', 'echo ho'), 'package-lock.json': '{}\n' },
    });
    const out = h.approve().stdout;
    assert.match(out, /^inconclusive: /);
    assert.match(out, /dependency manifest changed: package\.json/);
    assert.match(out, /dependency manifest changed: package-lock\.json/);
  });

  test('a changed CI or workflow file of the related repository still needs a person', () => {
    const h = atApprove({
      spec: SPEC.replace('- `docs/guide.md`: the guide', '- `docs/guide.md`: the guide\n- `.github/workflows/ci.yml`: ci\n- `Jenkinsfile`: ci'),
      commit: { 'docs/guide.md': 'guide\n', '.github/workflows/ci.yml': 'name: ci\n', Jenkinsfile: 'x\n' },
    });
    const out = h.approve().stdout;
    assert.match(out, /^inconclusive: /);
    assert.match(out, /CI configuration changed: \.github\/workflows\/ci\.yml/);
    assert.match(out, /CI configuration changed: Jenkinsfile/);
  });

  test('a changed runtime dependency is still a hard blocker', () => {
    const h = atApprove({
      spec: SPEC.replace('- `docs/guide.md`: the guide', '- `docs/guide.md`: the guide\n- `package.json`: deps'),
      commit: { 'docs/guide.md': 'guide\n', 'package.json': MANIFEST.replace('"dependencies": {}', '"dependencies": { "left-pad": "1.0.0" }') },
    });
    assert.match(h.approve().stdout, /^escalate: .*runtime dependencies changed in package\.json/);
  });

  test('a file outside the scope of the spec is not approved', () => {
    const h = atApprove({ commit: { 'docs/guide.md': 'guide\n', 'extra.md': 'x\n' } });
    assert.match(h.approve().stdout, /^inconclusive: .*files outside the scope: extra\.md/);
  });

  test('a branch that conflicts with the related default branch is a hard blocker', () => {
    const h = atApprove({ commit: { 'README.md': '# mine\n', 'docs/guide.md': 'guide\n' }, spec: SPEC.replace('- `docs/guide.md`: the guide', '- `docs/guide.md`: the guide\n- `README.md`: readme') });
    const other = join(h.t.dir, 'other');
    git(h.t.dir, 'clone', '-q', h.docs.bare, other);
    spawnSync('sh', ['-c', `printf '# theirs\\n' > README.md`], { cwd: other });
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    spawnSync('git', ['-C', h.docs.path, 'fetch', '-q', 'origin'], { env: h.t.env });
    assert.match(h.approve().stdout, /^escalate: .*conflicts with origin\/main/);
  });

  test('a head that moved after the review is not approved', () => {
    const h = atApprove();
    h.commit({ 'docs/guide.md': 'later\n' }, 'later');
    assert.match(h.approve().stdout, /^inconclusive: .*Branch head is the reviewed head|inconclusive: .*head recorded at review/);
  });
});
