// AI attribution in commit messages. The builder role forbids `Co-Authored-By:` and `Claude-Session:` lines in every
// repository, so selfcheck fails when a commit of the branch (merge-base of the base and HEAD, up to HEAD) holds one.
// The list is closed and has no config key: it matches the role. Read-only; git runs without a shell.
import { run } from './util.js';

const FORBIDDEN = /^(?:co-authored-by|claude-session):/i;
const HEAD_SEP = '\u001f';
const COMMIT_SEP = '\u001e';

/**
 * The commits of `worktree` since it left `base` whose message has a line that starts with a forbidden attribution.
 * @returns {{ error: string | null, commits: { sha: string, line: string }[] }} one entry per commit, with its first such line
 */
export function attributionProblems(worktree, base) {
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd: worktree });
  if (mb.status !== 0) return { error: `git merge-base ${base} HEAD failed: ${(mb.stderr || mb.error?.message || '').trim()}`, commits: [] };
  const log = run('git', ['log', `--format=%H${HEAD_SEP}%B${COMMIT_SEP}`, `${mb.stdout.trim()}..HEAD`], { cwd: worktree });
  if (log.status !== 0) return { error: `git log failed: ${(log.stderr || log.error?.message || '').trim()}`, commits: [] };
  const commits = [];
  for (const record of log.stdout.split(COMMIT_SEP)) {
    const at = record.indexOf(HEAD_SEP);
    if (at < 0) continue;
    const line = record.slice(at + 1).split(/\r?\n/).find((l) => FORBIDDEN.test(l));
    if (line !== undefined) commits.push({ sha: record.slice(0, at).trim(), line: line.trim() });
  }
  return { error: null, commits };
}
