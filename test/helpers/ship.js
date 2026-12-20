// What a builder does before `to gate`: one new commit on the job's branch, pushed to its remote. The engine reads the round's change
// from git, so a fixture that moves build>gate (or runs selfcheck) must make real work first. Every harness shares this one.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let shipped = 0;

/** Commits a change in the worktree of job `id` (`t.json(id).worktree`) and pushes `factory/<id>` to origin. `name` tells the files apart. */
export function ship(t, id, name = 'work') {
  const wt = t.json(id).worktree;
  shipped += 1;
  // A change to the file every fixture repository has (no added file, so an xs job stays inside its limits); a new file otherwise.
  const tracked = join(wt, 'app.txt');
  if (existsSync(tracked)) appendFileSync(tracked, `${name} ${shipped}\n`);
  else writeFileSync(join(wt, `${name}-${shipped}.txt`), `${name} ${shipped}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', `feat: ${name} ${shipped}`);
  git(wt, 'push', '-q', 'origin', `factory/${id}`);
}

/** Pushes `factory/<id>` of job `id` as it is: for a fixture that already committed its work in the worktree. */
export function push(t, id) {
  git(t.json(id).worktree, 'push', '-q', 'origin', `factory/${id}`);
}

/**
 * Makes the job's branch ready for `to gate` whatever the fixture did before: when the worktree already holds a commit past the head the
 * engine last gated or reviewed (the failed attempt, the previous round, or the base in round 1) it only pushes; otherwise it ships one.
 */
export function ready(t, id) {
  const job = t.json(id);
  const wt = job.worktree;
  const last = job.attempt?.round === job.round ? job.attempt.repos?.main?.head : job.round > 1 ? job.round_heads?.[job.round - 1] : null;
  const from = last ?? git(wt, 'merge-base', 'origin/main', 'HEAD');
  if (Number(git(wt, 'rev-list', '--count', `${from}..HEAD`)) === 0) ship(t, id);
  else push(t, id);
}
