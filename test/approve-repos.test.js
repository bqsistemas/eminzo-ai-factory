// factory/bin/approve on a job of several repositories: every repository is checked in its own worktree against its own base, the
// repository-specific rules stay with the main one, and the script never concludes (the LLM approver decides: Q4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { recordApproval } from '../factory/lib/job.js';
import { ID, MAIN, SPEC, git, ok, refused, repo, setup } from './helpers/repos-job.js';

const DESIGN = (extra = '') => `${SPEC}\n## Design\n- \`change.txt\`: the main change\n- \`api:change.txt\`: the endpoint\n- \`docs:change.txt\`: the page\n${extra}`;

/** A job at approve: every worktree has one commit, the gate passed, the code review passed and every head was recorded. */
function atApprove({ spec = DESIGN(), commits = {}, verdict = 'PASS' } = {}) {
  const t = setup({ spec });
  ok(t.job(ID, 'to', 'build'));
  const trees = { api: t.wt('api'), docs: t.wt('docs'), [MAIN]: t.worktree };
  for (const [name, dir] of Object.entries(trees)) {
    const files = { 'change.txt': `${name}\n`, ...(commits[name] ?? {}) };
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `${name} change`);
  }
  writeFileSync(join(t.jobDir, 'spec.md'), spec);
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n## Spec deviations\nNone\n');
  mkdirSync(join(t.jobDir, 'round-1'), { recursive: true });
  writeFileSync(join(t.jobDir, 'round-1/checks.md'), 'GATE: PASS\n');
  writeFileSync(join(t.jobDir, 'round-1/review-code.md'), `VERDICT: ${verdict}\n`);
  t.patch((j) => {
    j.stage = 'approve';
    j.round = 1;
    j.gate = 'PASS';
    j.agents = { builder: 'opus', reviewers: { code: 'sonnet' } };
    j.reviews = { code: 'PASS' };
    j.round_heads = { 1: git(t.worktree, 'rev-parse', 'HEAD') };
    for (const r of j.repos) if (!r.main) r.heads = { 1: git(trees[r.name], 'rev-parse', 'HEAD') };
  });
  t.approve = () => spawnSync('sh', [join(repo, 'factory/bin/approve'), ID], { encoding: 'utf8', cwd: t.root, env: t.env });
  t.trees = trees;
  return t;
}

test('a clean job of several repositories is never concluded by the script: inconclusive, no decision, the reasons kept', () => {
  const t = atApprove();
  const res = t.approve();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'inconclusive: several repositories (3), security surface (api)');
  assert.equal(existsSync(join(t.jobDir, 'decision.md')), false);
  const job = t.json();
  assert.equal(job.approval, undefined);
  assert.deepEqual(job.approval_inconclusive[0].flags, ['several repositories (3)', 'security surface (api)']);
  assert.deepEqual(job.approval_inconclusive[0].reasons, ['several repositories (3), security surface (api)']);
});

test('each repository is checked in its own worktree against its own base', () => {
  const t = atApprove({ commits: { docs: { 'extra.md': 'x\n' } } });
  const out = t.approve().stdout;
  assert.match(out, /^inconclusive: .*docs: files outside the scope: extra\.md/);
  assert.doesNotMatch(out, /api: /);
  assert.doesNotMatch(out, new RegExp(`${MAIN}: `), 'the main repository keeps its reasons unprefixed');
});

test('a related repository is checked against its design lines, `<name>:path`, never against the main ones', () => {
  const t = atApprove({ spec: DESIGN().replace('- `docs:change.txt`: the page\n', '') });
  assert.match(t.approve().stdout, /no files listed in the spec's ## Design for docs/);
});

test('a moved head of a related repository is named', () => {
  const t = atApprove();
  writeFileSync(join(t.trees.api, 'later.txt'), 'x\n');
  git(t.trees.api, 'add', '-A');
  git(t.trees.api, 'commit', '-q', '-m', 'later');
  const out = t.approve().stdout;
  assert.match(out, /api: the branch head is not the head recorded at review/);
});

test('the protected tests and engine paths are the main repository only; another repository still flags CI, manifests and sensitive paths', () => {
  const guarded = { 'test/guarded.test.js': '// changed\n', 'factory/lib/x.js': 'x\n' };
  const t = atApprove({
    spec: DESIGN('- `docs:.github/workflows/ci.yml`: ci\n- `docs:package-lock.json`: lock\n- `api:src/secret-store.js`: store\n- `api:factory/lib/x.js`: x\n- `api:test/guarded.test.js`: t\n'),
    commits: { docs: { '.github/workflows/ci.yml': 'name: ci\n', 'package-lock.json': '{}\n' }, api: { 'src/secret-store.js': 's\n', ...guarded } },
  });
  const out = t.approve().stdout;
  assert.match(out, /CI configuration changed: docs:\.github\/workflows\/ci\.yml/);
  assert.match(out, /dependency manifest changed: docs:package-lock\.json/);
  assert.match(out, /sensitive path: api:src\/secret-store\.js/);
  assert.doesNotMatch(out, /protected test: api:/);
  assert.doesNotMatch(out, /engine, CI or denied path: api:/);
});

test('a changed runtime dependency of any repository is no escalation: the LLM approver decides, and the reason names it', () => {
  const t = atApprove({
    spec: DESIGN('- `api:package.json`: a dependency\n'),
    commits: { api: { 'package.json': JSON.stringify({ name: 'api', dependencies: { left: '1.0.0' } }) } },
  });
  const res = t.approve();
  assert.match(res.stdout, /^inconclusive: /);
  assert.match(res.stdout, /api: runtime dependencies changed in package\.json/);
});

test('a conflict in a related repository is a hard blocker naming it', () => {
  const t = atApprove();
  // the base of docs moves with a conflicting change
  const other = join(t.dir, 'conflict');
  git(t.dir, 'clone', '-q', join(t.shared, 'origins/acme/docs.git'), other);
  writeFileSync(join(other, 'change.txt'), 'someone else\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'other');
  git(other, 'push', '-q', 'origin', 'main');
  assert.equal(spawnSync('git', ['fetch', '-q', 'origin'], { cwd: t.trees.docs, env: t.env }).status, 0);
  const res = t.approve();
  assert.match(res.stdout, /^escalate: docs: the branch conflicts with origin\/main/);
});

test('with a security surface in one repository the flag names it', () => {
  const t = atApprove();
  t.patch((j) => { j.repos.find((r) => r.name === 'api').surfaces = ['security']; });
  assert.match(t.approve().stdout, /security surface \(api\)/);
});

test('recordApproval keeps the head of every repository', () => {
  const t = atApprove();
  const head = git(t.worktree, 'rev-parse', 'HEAD');
  recordApproval(t.root, ID, head);
  const approval = t.json().approval;
  assert.equal(approval.by, 'script');
  assert.equal(approval.head, head);
  assert.deepEqual(approval.heads, { api: git(t.trees.api, 'rev-parse', 'HEAD'), docs: git(t.trees.docs, 'rev-parse', 'HEAD'), [MAIN]: head });
});

test('approve to merging is refused when any repository moved after review, naming it; nothing is written', () => {
  const t = atApprove();
  writeFileSync(join(t.jobDir, 'decision.md'), 'APPROVE\n\nAll repositories read.\n');
  t.patch((j) => { j.approve_entered = new Date(Date.now() - 60000).toISOString(); });
  writeFileSync(join(t.trees.docs, 'later.txt'), 'x\n');
  git(t.trees.docs, 'add', '-A');
  git(t.trees.docs, 'commit', '-q', '-m', 'later');
  const before = t.raw();
  refused(t.job(ID, 'to', 'merging'), /the branch head .* of docs is not the head reviewed in round 1 .*go back to build/);
  assert.equal(t.raw(), before);
});
