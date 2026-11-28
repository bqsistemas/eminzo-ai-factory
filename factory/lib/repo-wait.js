// The waits of a job on issues of other repositories (job.json `repo_wait`), as pure helpers: no file, git or network access.
//
//   repo_wait   [{ repo, issue, condition: 'pr_merged', since, last_activity, state: 'waiting'|'satisfied'|'failed', reason }]
//   repo_waits  the entries that ended, oldest first (at most 20), each with `until`
//
// `job <id> wait` is the only command that changes the state of an entry; `job <id> delegate` and `job new` create them.

export const MAX_HISTORY = 20;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const valid = (w) => isObject(w) && typeof w.repo === 'string' && Number.isInteger(w.issue) && w.issue > 0;

/** The entries of `job.repo_wait` that are not satisfied yet (waiting or failed). Never throws on a hand-edited job. */
export function pendingWaits(job) {
  return (Array.isArray(job?.repo_wait) ? job.repo_wait : []).filter((w) => valid(w) && w.state !== 'satisfied');
}

/** `waits for owner/x#74` (several: comma separated). */
export function waitingText(waits) {
  return `waits for ${waits.map((w) => `${w.repo}#${w.issue}`).join(', ')}`;
}

/** The history after `ended` entries joined it (each stamped with `until`), capped at the newest MAX_HISTORY. */
export function withHistory(job, ended, at) {
  const old = Array.isArray(job?.repo_waits) ? job.repo_waits : [];
  return [...old, ...ended.map((w) => ({ ...w, until: at }))].slice(-MAX_HISTORY);
}
