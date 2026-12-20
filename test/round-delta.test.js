// The round's change comes from git, never from build.md: build>gate and selfcheck refuse an attempt with no new commit (or one that
// is not pushed), and round-N/context.md carries the delta and the blockers of the last round whose file nobody touched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { roundContext } from '../factory/lib/round-context.js';
import { git, INTAKE, ok, refused, setup } from './helpers/job-harness.js';
import { ship } from './helpers/ship.js';
import * as multi from './helpers/repos-job.js';
import { issue } from './helpers/fake-gh-repos.js';
import { tempDir } from './helpers/tmp.js';

const READY = 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n\n## Changes\nNo file changed: every finding is disputed.\n';
const claims = (...paths) => `STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n\n## Changes\n${paths.map((p) => `- \`${p}\`: fixed`).join('\n')}\nImpact checked: none\n\n## PR\n#31\n`;

async function atBuild(t) {
  t.issue(7, { title: 'Header abbreviate' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
  ok(t, await t.job(id, 'to', 'build'));
  t.write(id, 'build.md', READY);
  t.pr(31, `factory/${id}`);
  return id;
}

const refusal = async (t, id) => {
  const res = await t.job(id, 'to', 'gate');
  assert.equal(res.status, 1, `expected a refusal: ${res.stdout}${res.stderr}`);
  return res.stderr;
};

// Round 1 shipped, gate passed, a review asked for CHANGES, the job is back at build in round 2.
async function atRound2(t) {
  const id = await atBuild(t);
  ship(t, id);
  ok(t, await t.job(id, 'to', 'gate'));
  const head1 = git(t.json(id).worktree, 'rev-parse', 'HEAD');
  t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
  ok(t, await t.job(id, 'to', 'review'));
  for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-1/review-${lens}.md`, 'VERDICT: CHANGES\n\n- [blocker] `app.txt:1`: wrong\n');
  ok(t, await t.job(id, 'to', 'build'));
  return { id, head1 };
}

describe('build>gate checks the builder claims against git', { concurrency: true }, () => {
  test('round 1 claiming a file with no commit is refused, with the base as the reference', async () => {
    const t = setup();
    const id = await atBuild(t);
    t.write(id, 'build.md', claims('apps/x/base-node.tsx'));
    await refused(t, id, 'to', 'gate');
    assert.match(await refusal(t, id), /build\.md says apps\/x\/base-node\.tsx changed, but no commit since the base \(merge base [0-9a-f]{7}\) touches it: the round is not ready/);
  });

  test('an empty round that claims no file is allowed (a builder disputing every finding)', async () => {
    const t = setup();
    const { id, head1 } = await atRound2(t);
    t.write(id, 'build.md', READY);
    ok(t, await t.job(id, 'to', 'gate'));
    assert.equal(t.json(id).attempt.round, 2);
    assert.equal(t.json(id).attempt.repos.main.head, head1);
  });

  test('a pushed new commit that touches the claimed file passes and records the attempt', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    t.write(id, 'build.md', claims('app.txt'));
    ok(t, await t.job(id, 'to', 'gate'));
    const job = t.json(id);
    assert.equal(job.attempt.round, 1);
    assert.equal(job.attempt.repos.main.head, git(job.worktree, 'rev-parse', 'HEAD'));
  });

  test('a local commit that is not pushed is refused, naming both heads', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    const wt = t.json(id).worktree;
    writeFileSync(join(wt, 'local.txt'), 'x\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'feat: local only');
    const head = git(wt, 'rev-parse', 'HEAD');
    assert.match(await refusal(t, id), new RegExp(`not pushed: local head ${head.slice(0, 7)}, origin/factory/${id} is at [0-9a-f]{7}`));
    git(wt, 'push', '-q', 'origin', `factory/${id}`);
    ok(t, await t.job(id, 'to', 'gate'));
  });

  test('a branch that was never pushed is refused', async () => {
    const t = setup();
    const id = await atBuild(t);
    const wt = t.json(id).worktree;
    writeFileSync(join(wt, 'local.txt'), 'x\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'feat: local only');
    assert.match(await refusal(t, id), /not pushed: local head [0-9a-f]{7}, origin\/factory\/\S+ does not exist/);
  });

  test('round 2 claiming the fixes with no new commit is refused (job 130), and passes once the file is committed', async () => {
    const t = setup();
    const { id, head1 } = await atRound2(t);
    t.write(id, 'build.md', claims('app.txt'));
    assert.match(await refusal(t, id), new RegExp(`build\\.md says app\\.txt changed, but no commit since round 1 \\(head ${head1.slice(0, 7)}\\) touches it: the round is not ready`));
    ship(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    assert.equal(t.json(id).attempt.round, 2);
  });

  test('a gate retry is measured from the round: an empty retry that claims nothing passes, a claim of an untouched file does not', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    t.write(id, 'build.md', claims('app.txt'));
    ok(t, await t.job(id, 'to', 'gate'));
    t.write(id, 'round-1/checks.md', 'GATE: FAIL\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', claims('app.txt'));
    ok(t, await t.job(id, 'to', 'gate')); // the round still changed app.txt: the retry fixes the environment
    t.write(id, 'round-1/checks.md', 'GATE: FAIL\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', claims('missing.txt'));
    assert.match(await refusal(t, id), /build\.md says missing\.txt changed, but no commit since the base/);
  });

  test('an unreachable remote fails open: a note on stderr and in attempt.notes, no refusal', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    git(t.root, 'remote', 'set-url', 'origin', join(t.dir, 'gone.git'));
    git(t.json(id).worktree, 'remote', 'set-url', 'origin', join(t.dir, 'gone.git'));
    const res = await t.job(id, 'to', 'gate');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /warning: could not check origin for factory\/\S+ .*the push was not verified/);
    assert.match(t.json(id).attempt.notes[0], /the push was not verified/);
  });

  test('selfcheck reports a claim git does not back, and nothing about the push', async () => {
    const t = setup();
    const id = await atBuild(t);
    t.write(id, 'build.md', claims('apps/x/base-node.tsx'));
    const bad = await t.job(id, 'selfcheck');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /selfcheck: build\.md says apps\/x\/base-node\.tsx changed, but no commit since the base/);
    const wt = t.json(id).worktree;
    writeFileSync(join(wt, 'apps.txt'), 'x\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'feat: not pushed yet');
    t.write(id, 'build.md', claims('apps.txt'));
    const good = await t.job(id, 'selfcheck');
    assert.equal(good.status, 0, good.stdout);
    assert.match(good.stdout, /selfcheck: ok/);
  });

  test('attempt is dropped when the round advances', async () => {
    const t = setup();
    const { id } = await atRound2(t);
    assert.equal(t.json(id).attempt, undefined);
  });
});

describe('several repositories', () => {
  const ID = multi.ID;
  const BRANCH = `factory/${ID}`;

  function atBuild() {
    const slug = `acme/${multi.MAIN}`;
    const t = multi.setup({
      ghState: {
        tokens: { alice: 'tok-main' },
        repos: {
          [slug]: { labels: ['factory', 'factory:needs-human'], issues: [issue(312)], prs: [] },
          'acme/api': { labels: [], issues: [], prs: [] },
          'acme/docs': { labels: [], issues: [], prs: [] },
        },
      },
    });
    multi.ok(t.job(ID, 'to', 'build'));
    t.trees = { api: t.wt('api'), docs: t.wt('docs'), [multi.MAIN]: t.worktree };
    writeFileSync(join(t.jobDir, 'build.md'), READY);
    return t;
  }
  const commit = (dir, name) => {
    writeFileSync(join(dir, `${name}.txt`), `${name}\n`);
    multi.git(dir, 'add', '-A');
    multi.git(dir, 'commit', '-q', '-m', `feat: ${name}`);
  };
  const push = (t, name) => {
    const res = spawnSync('git', ['push', '-q', '-u', 'origin', BRANCH], { cwd: t.trees[name], env: t.env, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(res.stderr);
  };

  test('a claim under a repository heading that has no commit is refused, naming the repository; docs claiming nothing is fine', () => {
    const t = atBuild();
    writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Changes\n### api\n- `src/detail.js`: endpoint\n### docs\nNothing.\n');
    multi.refused(t.job(ID, 'to', 'gate'), /^refused: api: build\.md says src\/detail\.js changed, but no commit since the base[^;]*: the round is not ready$/m);
    writeFileSync(join(t.jobDir, 'build.md'), `STATUS: READY\n\n# Build\n\n## Changes\n- \`api:src/detail.js\`: endpoint\n`);
    multi.refused(t.job(ID, 'to', 'gate'), /api: build\.md says src\/detail\.js changed/);
  });

  test('a repository that moved but is not pushed is refused by name; pushed, the job passes', () => {
    const t = atBuild();
    for (const name of ['api', 'docs', multi.MAIN]) push(t, name); // the branches exist on the remotes
    commit(t.trees.api, 'api-work');
    writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n## Changes\n- `api:api-work.txt`: work\n');
    multi.refused(t.job(ID, 'to', 'gate'), /api: not pushed: local head [0-9a-f]{7}/);
    for (const name of ['api']) push(t, name);
    multi.ok(t.job(ID, 'to', 'gate'));
    const job = t.json();
    assert.deepEqual(Object.keys(job.attempt.repos).sort(), ['api', 'docs', multi.MAIN].sort());
  });
});

describe('round-N/context.md carries the delta', () => {
  function fixture() {
    const dir = tempDir('factory-delta-');
    const origin = join(dir, 'origin.git');
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
    const main = join(dir, 'main');
    git(dir, 'clone', '-q', origin, main);
    writeFileSync(join(main, 'a.js'), 'a\n');
    writeFileSync(join(main, 'b.js'), 'b\n');
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'init');
    git(main, 'push', '-q', 'origin', 'HEAD:main');
    const id = '001-x';
    const worktree = join(main, '.worktrees', id);
    git(main, 'worktree', 'add', '-q', '-b', `factory/${id}`, worktree, 'origin/main');
    mkdirSync(join(main, 'factory/jobs', id, 'round-1'), { recursive: true });
    return { main, worktree, id, jobDir: join(main, 'factory/jobs', id) };
  }

  test('lists the commits and files with +/- and the blockers whose file this round did not touch', () => {
    const { main, worktree, id, jobDir } = fixture();
    writeFileSync(join(worktree, 'a.js'), 'a2\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'feat: first');
    const head1 = git(worktree, 'rev-parse', 'HEAD');
    writeFileSync(join(worktree, 'b.js'), 'b2\nb3\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'fix: second');
    writeFileSync(join(jobDir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: z\n');
    writeFileSync(join(jobDir, 'round-1/review-code.md'), 'VERDICT: CHANGES\n\n- [blocker] `a.js:1`: stale\n- [blocker] `b.js:1`: wrong\n');
    const text = roundContext(main, { base: 'origin/main' }, { id, round: 2, worktree, lane: 'normal', round_heads: { 1: head1 } });
    assert.match(text, /## Round delta/);
    assert.match(text, new RegExp(`since round 1 \\(head ${head1.slice(0, 7)}\\)[^\\n]*1 commit, 1 file, \\+2 -1`));
    assert.match(text, /fix: second/);
    assert.match(text, /- b\.js \+2 -1/);
    assert.match(text, /- code: a\.js untouched since round 1: .*stale/);
    assert.doesNotMatch(text, /b\.js untouched/);
  });

  test('says nothing about untouched blockers in round 1, and says plainly that the round has no new commit', () => {
    const { main, worktree, id, jobDir } = fixture();
    writeFileSync(join(jobDir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: z\n');
    const text = roundContext(main, { base: 'origin/main' }, { id, round: 1, worktree, lane: 'normal' });
    assert.match(text, /No new commits this round \(head [0-9a-f]{7}\), since the base/);
    assert.doesNotMatch(text, /untouched/i);
  });

  test('a blocker that cites an absolute worktree path is matched against the delta, and a retry is noted', () => {
    const { main, worktree, id, jobDir } = fixture();
    writeFileSync(join(worktree, 'a.js'), 'a2\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'feat: first');
    const head1 = git(worktree, 'rev-parse', 'HEAD');
    writeFileSync(join(worktree, 'b.js'), 'b2\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-q', '-m', 'fix: second');
    writeFileSync(join(jobDir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: z\n');
    writeFileSync(join(jobDir, 'round-1/review-code.md'), `VERDICT: CHANGES\n\n- [blocker] \`${worktree}/a.js:1\`: stale\n`);
    const attempt = { round: 2, repos: { main: { head: git(worktree, 'rev-parse', 'HEAD'), retry_from: head1 } }, notes: ['could not check origin'] };
    const text = roundContext(main, { base: 'origin/main' }, { id, round: 2, worktree, lane: 'normal', round_heads: { 1: head1 }, attempt });
    assert.match(text, /- code: a\.js untouched since round 1/);
    assert.match(text, /Gate retry: 1 new commit since the failed gate attempt/);
    assert.match(text, /- Note: could not check origin/);
  });
});
