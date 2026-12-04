// The one accessor over the repositories of a job. Pure: no file, git or network access, so the engine (Node) and the
// dashboard (browser) import the same file.
//
// The top level of job.json is the main repository (worktree, branch, pr, gate, round_heads, gated, stage). Only a job
// whose plan lists 2 or more repositories has `repos`, one entry per plan repository in plan order, the main one
// included (`main: true`, holding no dynamic state of its own). Every path that handles N repositories loops over
// `jobRepos(job)`; a single-repository job is one synthesized main entry, so N=1 runs the same loop once.

/** Keys an engine build that delegated or hosted parts wrote. Jobs that carry any of them are shown, never moved. */
const LEGACY_KEYS = Object.freeze(['delegations', 'hosted', 'repo_wait', 'repo_waits', 'origin', 'origin_unverified']);

const filled = (value) => {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
};

/** True for a job made by an older engine build that delegated or hosted parts (those features no longer exist). */
export function isLegacyCrossRepo(job) {
  return Boolean(job) && LEGACY_KEYS.some((key) => filled(job[key]));
}

/** True when the plan lists 2 or more repositories, so the job keeps its other repositories in `repos`. */
export function isMultiRepo(job) {
  return Array.isArray(job?.repos) && job.repos.length > 1;
}

/** The main repository of a job as an entry: the dynamic state comes from the top level. */
function mainEntry(job, stored = {}) {
  return {
    ...stored,
    name: stored.name ?? null,
    main: true,
    worktree: job.worktree,
    branch: job.branch,
    pr: job.pr ?? null,
    // The main repository's own verdict (`checks-<main>.md`) when the job has several repositories; the aggregate before it is known.
    gate: stored.gate ?? job.gate ?? null,
    heads: job.round_heads ?? {},
    gated: job.gated ?? null,
    merged: job.stage === 'merged' || stored.merged === true,
  };
}

/**
 * The repositories of a job, always an array, in plan order:
 * - with `repos`: its entries, the main one filled from the top level;
 * - without: one synthesized main entry (`name: null`);
 * - for display only, at `spec-review` with a plan of 2 or more repositories: the names of the plan, no dynamic state.
 */
export function jobRepos(job) {
  if (Array.isArray(job?.repos) && job.repos.length) return job.repos.map((r) => (r.main ? mainEntry(job, r) : { merged: false, ...r }));
  const planned = job?.plan?.repositories;
  if (job?.stage === 'spec-review' && Array.isArray(planned) && planned.length > 1) {
    return planned.map((r) => ({ name: r.name, role: r.role, changes: r.changes, ...(r.surfaces ? { surfaces: r.surfaces } : {}) }));
  }
  return [mainEntry(job ?? {})];
}

/**
 * The pull requests in the order they merge: the plan order. A person merges the other repositories; the factory merges
 * the main one (when `autoMerge`, true by default, and the job has no `person_merge`) once every repository listed before it is merged. A single-repository
 * job has no merge order (`[]`).
 * @returns {{ name: string, order: number, main: boolean, pr: number | null, state: 'merged' | 'open', by: 'person' | 'factory' }[]}
 */
export function mergeOrder(job, { autoMerge = true } = {}) {
  if (!isMultiRepo(job)) return [];
  return jobRepos(job).map((r, i) => ({
    name: r.name,
    order: i + 1,
    main: Boolean(r.main),
    pr: r.pr ?? null,
    state: r.merged ? 'merged' : 'open',
    by: r.main && autoMerge && !job.person_merge?.length ? 'factory' : 'person',
  }));
}

/**
 * What a card, a ghost or a tab says about one repository of a job: a tone for the dot, a short word and its pull request.
 * `ctx.autoMerge` (default true) says who merges the main repository.
 * @returns {{ tone: 'done' | 'run' | 'ok' | 'bad' | 'you' | 'wait' | 'idle', word: string, pr: number | null }}
 */
export function repoStatus(job, repo, ctx = {}) {
  const pr = repo.pr ?? null;
  const say = (tone, word) => ({ tone, word, pr });
  if (repo.merged || job.stage === 'merged') return say('done', 'merged');
  const list = jobRepos(job);
  const index = list.findIndex((r) => r.name === repo.name);
  switch (job.stage) {
    case 'build': {
      const now = job.building?.repo ?? list.find((r) => !r.merged)?.name;
      const at = list.findIndex((r) => r.name === now);
      if (index === at) return say('run', 'building');
      return index < at ? say('done', 'ready') : say('idle', 'later');
    }
    case 'gate':
      if (repo.gate === 'PASS') return say('ok', repo.checks === 'generated' ? 'generated checks pass' : repo.checks === 'none' ? 'no verification' : 'checks pass');
      if (repo.gate === 'FAIL') return say('bad', 'checks fail');
      return say('run', 'running');
    case 'review':
    case 'approve':
    case 'merging':
      return say('ok', 'checks pass');
    case 'awaiting-merge': {
      const entry = mergeOrder(job, ctx).find((r) => r.name === repo.name);
      return entry?.by === 'factory' ? say('wait', 'the factory, last') : say('you', 'yours to merge');
    }
    default:
      return say('idle', repo.gate === 'PASS' ? 'checks pass' : repo.gate === 'FAIL' ? 'checks fail' : job.stage);
  }
}

/**
 * A string that holds a path of this machine (it would carry the user name): an absolute path under the folders a checkout, a worktree
 * or a transcript lives in, a home path, a Windows drive path, or a worktree. An API path like `/payments/{id}/detail` is not one.
 */
export const LOCAL_PATH = /(^|[\s"'=(])(\/(?:Users|home|private|var|tmp)\/|~\/|[A-Za-z]:\\)|\/\.worktrees\//;
const text = (v) => (typeof v === 'string' && !LOCAL_PATH.test(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && !LOCAL_PATH.test(x)) : []);

/**
 * The repositories of a job as they leave the machine (product.json, MCP): `[{ name, slug, main, role, changes, surfaces,
 * acs, pr, gate, checks, merged }]`. Never a checkout, worktree, remote or head. `[]` for a single-repository job. The main
 * repository always runs its own factory checks, so its `checks` is `factory`.
 */
export function publicRepos(job) {
  if (!isMultiRepo(job)) return [];
  return jobRepos(job).map((r) => ({
    name: text(r.name), slug: text(r.slug), main: Boolean(r.main), role: text(r.role), changes: text(r.changes),
    surfaces: list(r.surfaces), acs: list(r.acs), pr: Number.isInteger(r.pr) ? r.pr : null,
    gate: r.gate === 'PASS' || r.gate === 'FAIL' ? r.gate : null,
    checks: r.main ? 'factory' : ['factory', 'generated', 'none'].includes(r.checks) ? r.checks : null,
    merged: Boolean(r.merged),
  }));
}
