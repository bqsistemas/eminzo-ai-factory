// The round's change comes from git, never from build.md: build>gate and selfcheck refuse an attempt with no new commit (or one that
// is not pushed), and round-N/context.md carries the delta and the blockers of the last round whose file nobody touched.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { roundContext } from '../factory/lib/round-context.js';
import { git, INTAKE, ok, refused, setup, ship } from './helpers/job-harness.js';
import * as multi from './helpers/repos-job.js';
import { issue } from './helpers/fake-gh-repos.js';
import { tempDir } from './helpers/tmp.js';

const READY = 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n\n## Changes\nI fixed every finding.\n';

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

describe('build>gate reads the delta from git', { concurrency: true }, () => {
  test('round 1 with no commit is refused, with the base as the reference', async () => {
    const t = setup();
    const id = await atBuild(t);
    await refused(t, id, 'to', 'gate');
    assert.match(await refusal(t, id), /no new commits since the base \(merge base [0-9a-f]{7}\): the round is not ready/);
  });

  test('a pushed new commit passes and records the attempt', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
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
    const text = await refusal(t, id);
    assert.match(text, new RegExp(`not pushed: local head ${head.slice(0, 7)}, origin/factory/${id} is at [0-9a-f]{7}`));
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

  test('round 2 with no new commit is refused even when build.md claims the fixes (job 130)', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    const head1 = git(t.json(id).worktree, 'rev-parse', 'HEAD');
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    for (const lens of Object.keys(t.json(id).reviews)) t.write(id, `round-1/review-${lens}.md`, 'VERDICT: CHANGES\n\n- [blocker] `app.txt:1`: wrong\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', READY);
    assert.match(await refusal(t, id), new RegExp(`no new commits since round 1 \\(head ${head1.slice(0, 7)}\\): the round is not ready`));
    ship(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    assert.equal(t.json(id).attempt.round, 2);
  });

  test('a gate retry with no new commit is refused against the failed attempt', async () => {
    const t = setup();
    const id = await atBuild(t);
    ship(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    const failed = git(t.json(id).worktree, 'rev-parse', 'HEAD');
    t.write(id, 'round-1/checks.md', 'GATE: FAIL\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', READY);
    assert.match(await refusal(t, id), new RegExp(`no new commits since the failed gate attempt \\(head ${failed.slice(0, 7)}\\)`));
    ship(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
  });

  test('selfcheck reports the empty delta as a problem, and nothing about the push', async () => {
    const t = setup();
    const id = await atBuild(t);
    const empty = await t.job(id, 'selfcheck');
    assert.equal(empty.status, 1);
    assert.match(empty.stdout, /selfcheck: no new commits since the base \(merge base [0-9a-f]{7}\): the round is not ready/);
    const wt = t.json(id).worktree;
    writeFileSync(join(wt, 'local.txt'), 'x\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'feat: not pushed yet');
    const committed = await t.job(id, 'selfcheck');
    assert.equal(committed.status, 0, committed.stdout);
    assert.match(committed.stdout, /selfcheck: ok/);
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

  test('no repository with a commit is refused, naming each one', () => {
    const t = atBuild();
    const res = t.job(ID, 'to', 'gate');
    multi.refused(res, /api: no new commits since the base[\s\S]*docs: no new commits since the base/);
  });

  test('a repository that moved but is not pushed is refused by name; pushed, the job passes', () => {
    const t = atBuild();
    for (const name of ['api', 'docs', multi.MAIN]) push(t, name); // the branches exist on the remotes
    commit(t.trees.api, 'api-work');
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

  test('says nothing about untouched blockers in round 1, and marks an empty delta', () => {
    const { main, worktree, id, jobDir } = fixture();
    writeFileSync(join(jobDir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: z\n');
    const text = roundContext(main, { base: 'origin/main' }, { id, round: 1, worktree, lane: 'normal' });
    assert.match(text, /\(empty\)/);
    assert.doesNotMatch(text, /untouched/i);
  });
});

