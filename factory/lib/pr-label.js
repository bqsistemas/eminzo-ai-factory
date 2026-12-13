// The label `factory:pr` on the pull requests of a job. Pure logic, no state: the engine (job.js) decides when, this decides what.
//   isJobBranch(name)        true only for `factory/<job id>` (never `factory/learnings` or any other branch)
//   prsToLabel(list, owner)  the PRs of `gh pr list` that are ours (not a fork), on a job branch and without the label yet
//   addPrLabel(call, number) `pr edit --add-label`; when it fails the label is created (`--force`) and the edit repeats once
// `call(args)` runs gh with those arguments and throws when it fails. Only a PR number ever reaches gh, never text read from GitHub.
import { ENGINE_LABELS, PR_LABEL } from './labels.js';
import { JOB_ID } from './util.js';

const PREFIX = 'factory/';

export function isJobBranch(name) {
  return typeof name === 'string' && name.startsWith(PREFIX) && JOB_ID.test(name.slice(PREFIX.length));
}

const loginOf = (o) => String(o?.login ?? '').toLowerCase();

/** `owner` (lower case) is the repository's owner when known, else null: then only `isCrossRepository` tells a fork. */
export function prsToLabel(list, owner) {
  if (!Array.isArray(list)) return [];
  return list.filter((p) => Number.isInteger(p?.number) && p.isCrossRepository === false
    && (!owner || loginOf(p.headRepositoryOwner) === owner)
    && isJobBranch(p.headRefName)
    && !(Array.isArray(p.labels) ? p.labels : []).some((l) => l?.name === PR_LABEL));
}

/** @returns {{ ok: boolean, created: boolean, error: string | null }} never throws */
export function addPrLabel(call, number) {
  const edit = () => call(['pr', 'edit', String(number), '--add-label', PR_LABEL]);
  try {
    edit();
    return { ok: true, created: false, error: null };
  } catch { /* the label may be missing in this repository: create it, then try once more */ }
  const label = ENGINE_LABELS.find((l) => l.name === PR_LABEL);
  try {
    call(['label', 'create', PR_LABEL, '--color', label.color, '--description', label.description, '--force']);
    edit();
    return { ok: true, created: true, error: null };
  } catch (err) {
    return { ok: false, created: false, error: String(err?.message ?? err) };
  }
}
