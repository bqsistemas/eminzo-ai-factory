// Process warnings: selfcheck's warnings are shown to the people and agents who judge the work. The gate lists them in
// round-N/context.md (`## Process warnings`, omitted when there are none) and `job <id> to review` posts them once on the PR.
// Neither ever blocks. Same fake-gh harness as test/check-reuse-gate.test.js; a wrapper around it logs every `gh` call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { git, setup, ok, building } from './helpers/check-reuse-harness.js';
import { ready } from './helpers/ship.js';

const PLAN = '# Plan\n\n## Files that change\n- feature.txt\n\n## Order of work\n1. test\n\n## Risks\nnone\n\n## Proof\n- AC-1: test/feature.test.js\n';

/** Puts a logging `gh` in front of the harness one; `FAIL_PR_COMMENT` in the job env makes `gh pr comment` fail. */
function logGh(t) {
  const log = join(t.dir, 'gh-calls.jsonl');
  const wrapper = join(t.dir, 'gh-logged');
  const inner = t.env.FACTORY_GH;
  writeFileSync(log, '');
  writeFileSync(wrapper, `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const i = args.indexOf('--body-file');
const entry = { args, body: i >= 0 ? fs.readFileSync(args[i + 1], 'utf8') : null };
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + '\\n');
if (args[0] === 'pr' && args[1] === 'comment' && process.env.FAIL_PR_COMMENT) { process.stderr.write('HTTP 502\\n'); process.exit(1); }
const res = spawnSync(${JSON.stringify(inner)}, args, { encoding: 'utf8' });
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exit(res.status ?? 1);
`);
  chmodSync(wrapper, 0o755);
  t.env.FACTORY_GH = wrapper;
  return () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .filter((c) => c.args[0] === 'pr' && c.args[1] === 'comment' && /factory:process-warnings/.test(c.body ?? ''));
}

const setLanguage = (t, language) => {
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), language }));
};

/** A job through the gate (PASS) and ready for `to review`; `tidy` gives it a plan.md and a test, so selfcheck has no warning. */
async function gated(t, { tidy = false } = {}) {
  const { id, worktree } = await building(t);
  if (tidy) {
    t.write(id, 'plan.md', PLAN);
    writeFileSync(join(worktree, 'feature.test.js'), "test('AC-1: it works', () => {});\n");
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'test: AC-1');
  }
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ready(t, id);
  ok(await t.job(id, 'to', 'gate'));
  ok(await t.bin('gate', [id]));
  assert.equal(t.read(id, 'round-1/checks.md').split('\n')[0], 'GATE: PASS');
  return id;
}

test('the gate lists the selfcheck warnings of the head under ## Process warnings in context.md, and still passes', async () => {
  const t = setup();
  const id = await gated(t);
  const context = t.read(id, 'round-1/context.md');
  assert.match(context, /^## Process warnings$/m);
  assert.match(context, /^- AC-1 has no test: /m);
  assert.match(context, /^- plan\.md is missing/m);
});

test('with no warning the gate writes no ## Process warnings section', async () => {
  const t = setup();
  const id = await gated(t, { tidy: true });
  assert.doesNotMatch(t.read(id, 'round-1/context.md'), /Process warnings/);
});

test('to review posts ONE comment with the warnings on the job PR and goes ahead', async () => {
  const t = setup();
  setLanguage(t, 'en');
  const posted = logGh(t);
  const id = await gated(t);
  ok(await t.job(id, 'to', 'review'));
  assert.equal(t.json(id).stage, 'review');
  const comments = posted();
  assert.equal(comments.length, 1);
  assert.equal(comments[0].args[2], '31');
  assert.match(comments[0].body, new RegExp(`^<!-- factory:process-warnings ${id} -->`));
  assert.match(comments[0].body, /The gate passed\. These process warnings did not block it/);
  assert.match(comments[0].body, /^- `AC-1 has no test: /m);
  assert.match(comments[0].body, /^- `plan\.md is missing/m);
});

test('the comment is rendered in the job language (es and pt)', async () => {
  for (const [language, pattern] of [['es', /El gate pasó\. Estas advertencias de proceso/], ['pt', /O gate passou\. Estes avisos de processo/]]) {
    const t = setup();
    setLanguage(t, language);
    const posted = logGh(t);
    const id = await gated(t);
    ok(await t.job(id, 'to', 'review'));
    assert.match(posted()[0].body, pattern, language);
  }
});

test('with no warning to review posts no comment', async () => {
  const t = setup();
  const posted = logGh(t);
  const id = await gated(t, { tidy: true });
  ok(await t.job(id, 'to', 'review'));
  assert.equal(posted().length, 0);
});

test('a failed comment is a warning on stderr: the transition still goes ahead', async () => {
  const t = setup();
  const posted = logGh(t);
  t.env.FAIL_PR_COMMENT = '1';
  const id = await gated(t);
  const res = await t.job(id, 'to', 'review');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(t.json(id).stage, 'review');
  assert.match(res.stderr, /warning: could not post the process warnings on PR #31/);
  assert.equal(posted().length, 1, 'it tried once');
});

/** Round 1 reviewed with CHANGES, then a new commit, build, gate (PASS) and `to review` of round 2. */
async function secondRound(t, id, worktree, { files }) {
  for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-1/review-${lens}.md`, 'VERDICT: CHANGES\n\n## Findings\n- [blocker] `feature.txt:1`: redo\n');
  ok(await t.job(id, 'to', 'build'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(worktree, name), text);
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-q', '-m', 'fix: round 2');
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  ready(t, id);
  ok(await t.job(id, 'to', 'gate'));
  ok(await t.bin('gate', [id]));
  assert.equal(t.read(id, 'round-2/checks.md').split('\n')[0], 'GATE: PASS');
  ok(await t.job(id, 'to', 'review'));
}

test('the same warnings are posted once across rounds; a changed list is posted again', async () => {
  const t = setup();
  setLanguage(t, 'en');
  const posted = logGh(t);
  const id = await gated(t);
  const { worktree } = t.json(id);
  ok(await t.job(id, 'to', 'review'));
  assert.equal(posted().length, 1);
  assert.ok(t.json(id).process_warnings_posted, 'the posted list is recorded in job.json');
  // Round 2 leaves the warnings as they were (same two): no second comment.
  await secondRound(t, id, worktree, { files: { 'more.txt': 'x\n' } });
  assert.equal(t.json(id).round, 2);
  assert.equal(posted().length, 1, 'the unchanged list is not posted again');
  // Round 3 fixes plan.md: the list changed, so it is posted again.
  t.write(id, 'plan.md', PLAN);
  for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-2/review-${lens}.md`, 'VERDICT: CHANGES\n\n## Findings\n- [blocker] `feature.txt:1`: redo\n');
  ok(await t.job(id, 'to', 'build'));
  writeFileSync(join(worktree, 'again.txt'), 'x\n');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-q', '-m', 'fix: round 3');
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  ready(t, id);
  ok(await t.job(id, 'to', 'gate'));
  ok(await t.bin('gate', [id]));
  ok(await t.job(id, 'to', 'review'));
  const comments = posted();
  assert.equal(comments.length, 2);
  assert.doesNotMatch(comments[1].body, /plan\.md is missing/);
  assert.match(comments[1].body, /AC-1 has no test/);
});

test('an item with @user and a factory marker in a branch path cannot notify anyone or pass for a factory comment', async () => {
  const t = setup();
  const posted = logGh(t);
  const id = await gated(t);
  t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1 [demo]: it looks right.\n');
  const worktree = t.json(id).worktree;
  const name = 'src/@someone <!-- factory:x -->.js';
  mkdirSync(join(worktree, 'src'), { recursive: true });
  writeFileSync(join(worktree, name), 'export {};\n');
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-q', '-m', 'feat: odd name');
  ok(await t.job(id, 'to', 'review'));
  const body = posted()[0].body;
  assert.match(body, /changes behavior files/);
  const item = body.split('\n').find((l) => l.includes('@someone'));
  assert.match(item, /^- `.*@someone.*`$/, 'the item is one code span');
  assert.doesNotMatch(body.split('\n').slice(1).join('\n'), /<!-- factory:/);
});
