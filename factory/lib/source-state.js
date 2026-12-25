// The state of the source a read-only worker stage (spec) must not change, recorded when the job ENTERS the stage and compared when
// the stage closes (`job <id> check`, and every transition out of it). Comparing with the state at entry, not with the base, is
// what keeps a job whose worktree already holds commits (an xs job promoted to spec) usable. It is an extra check next to the
// Edit/Write guards and the read-only shell; the build stage is isolated by the OS sandbox (isolation.js), not by a snapshot.
//
// A state is the worktree's HEAD plus a hash over what `git status` lists: every changed or untracked path with the hash of its
// content, so editing a file that was already dirty shows too.
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';

import { run } from './util.js';

const MAX_FILES = 200; // per-path detail kept in job.json, to name what changed; past it only the hash is kept

const git = (dir, args, opts) => run('git', args, { cwd: dir, ...opts });

/** `{ head, hash, files? }` of a checkout, or `{ error }`. */
export function captureState(dir) {
  if (!dir || !existsSync(dir)) return { error: `${dir ?? 'no checkout'} does not exist` };
  const head = git(dir, ['rev-parse', 'HEAD']);
  if (head.status !== 0) return { error: `git could not read HEAD in ${dir}` };
  const status = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (status.status !== 0) return { error: `git status failed in ${dir}` };
  const entries = [];
  const parts = status.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.length < 4) continue;
    const code = part.slice(0, 2);
    entries.push({ code, path: part.slice(3) });
    if (code[0] === 'R' || code[0] === 'C') i++; // the next field is the old path
  }
  const live = entries.filter(({ path }) => { try { return statSync(`${dir}/${path}`).isFile(); } catch { return false; } });
  const hashes = new Map();
  if (live.length) {
    const out = git(dir, ['hash-object', '--stdin-paths'], { input: `${live.map((e) => e.path).join('\n')}\n` });
    const lines = out.status === 0 ? out.stdout.split('\n').filter(Boolean) : [];
    if (lines.length !== live.length || live.some(({ path }) => path.includes('\n'))) return { error: `could not hash the changed files of ${dir}` };
    live.forEach(({ path }, i) => hashes.set(path, lines[i]));
  }
  const files = Object.fromEntries(entries.sort((a, b) => (a.path < b.path ? -1 : 1)).map(({ code, path }) => [path, `${code}:${hashes.get(path) ?? 'absent'}`]));
  const hash = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return { head: head.stdout.trim(), hash, ...(entries.length <= MAX_FILES ? { files } : {}) };
}

/** The `stage_source` record for a stage: `checkouts` are `{ path }`; a checkout that cannot be read is recorded with its error. */
export function snapshotOf(stage, round, at, checkouts) {
  return {
    stage, round: round ?? null, at,
    checkouts: checkouts.map(({ path }) => ({ path, ...captureState(path) })),
  };
}

/** Why the source cannot be said to be unchanged since `snapshot` (the job's stage_source) for this stage and round; [] when it is. */
export function sourceProblems(snapshot, stage, round, hint = '') {
  if (!snapshot || snapshot.stage !== stage || (snapshot.round ?? null) !== (round ?? null) || !Array.isArray(snapshot.checkouts)) {
    return [`cannot verify the source: no snapshot of it was taken when the job entered ${stage} (round ${round ?? '?'})${hint}`];
  }
  if (!snapshot.checkouts.length) return [`cannot verify the source: the snapshot of ${stage} has no checkout`];
  const problems = [];
  for (const before of snapshot.checkouts) {
    if (before.error || !before.head || !before.hash) { problems.push(`cannot verify the source: ${before.error ?? `the snapshot of ${before.path} is incomplete`}${hint}`); continue; }
    const now = captureState(before.path);
    if (now.error) { problems.push(`cannot verify the source: ${now.error}`); continue; }
    if (now.head !== before.head) problems.push(`source changed during ${stage}: ${before.path} moved from ${before.head.slice(0, 8)} to ${now.head.slice(0, 8)} (a new commit)`);
    if (now.hash !== before.hash) {
      const a = before.files ?? {};
      const b = now.files ?? {};
      const names = Object.keys({ ...a, ...b }).filter((p) => a[p] !== b[p]);
      problems.push(`source changed during ${stage}: ${names.length ? names.slice(0, 5).join(', ') : 'files'} in ${before.path}`);
    }
  }
  return problems;
}
