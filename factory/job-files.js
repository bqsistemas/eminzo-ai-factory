// Pure helpers over a board job: the pipeline stages derived from its stage, the details of one stage, the allowlisted
// artifact files, and the GitHub links. They run in the browser (imported by dashboard.js) and in Node (the tests).
import { roundsOf, costAvailable, costLabel } from './activity.js';
import { isMultiRepo, jobRepos } from './job-repos.js';

export const CANVAS_STAGES = Object.freeze([
  ['intake', 'Intake'], ['spec', 'Spec'], ['build', 'Build'], ['gate', 'Gate'],
  ['review', 'Review'], ['approve', 'Approve'], ['merge', 'Merge'],
].map(([key, label]) => Object.freeze({ key, label })));

const SOURCE_STAGE = Object.freeze({
  'needs-info': 'intake', 'spec-review': 'spec', 'awaiting-merge': 'merge', 'merging': 'merge',
  'needs-human': 'needs-human', merged: 'merge',
});
const STAGE_AGENTS = Object.freeze({ intake: 'intake', spec: 'spec-writer', build: 'builder', gate: 'builder', review: 'reviewers', approve: 'approver', merge: 'approver' });
const WORKER_STAGES = new Set(['intake', 'spec', 'build']);
const REVIEWERS = Object.freeze(['security', 'ux', 'ui', 'code']);
const STAGE_ROLES = Object.freeze({
  // The older roles stay for the history of jobs that ran before the job worker; `worker` is shown once, see workerHome.
  intake: ['intake'], spec: ['spec-writer'], build: ['builder'], gate: [],
  review: REVIEWERS.map((lens) => `review-${lens}`), approve: ['approver'], merge: ['approver'],
});
const DASH = 'Not available';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = (value) => Number.isFinite(value) && value >= 0;
const display = (value) => typeof value === 'string' && value.trim() ? value : DASH;

function mappedStage(job) {
  const stage = typeof job?.stage === 'string' ? job.stage : '';
  if (stage === 'rejected') {
    if (job.intake?.decision === 'REJECT') return 'intake';
    const rounds = Array.isArray(job.history) ? job.history : [];
    const reviewEvidence = [...rounds.map((round) => round?.reviews), job.reviews]
      .filter((reviews) => isObject(reviews) && Object.keys(reviews).length > 0);
    if (reviewEvidence.length) {
      const latestReviews = reviewEvidence.at(-1);
      const routedReviewers = isObject(job.agents?.reviewers) ? Object.keys(job.agents.reviewers) : [];
      return routedReviewers.length > 0 && routedReviewers.every((name) => latestReviews[name] === 'PASS')
        ? 'approve'
        : 'review';
    }
    if (job.gate || rounds.some((round) => round?.gate)) return 'gate';
    if (job.pr || (number(job.round) && job.round > 0)) return 'build';
    if (job.intake?.decision === 'ACCEPT') return 'spec';
    return 'intake';
  }
  if (stage === 'needs-human') {
    const from = typeof job.parked_from === 'string' ? job.parked_from : '';
    const parkedStage = SOURCE_STAGE[from] || from;
    return CANVAS_STAGES.some((item) => item.key === parkedStage) ? parkedStage : 'needs-human';
  }
  const candidate = SOURCE_STAGE[stage] || stage;
  return CANVAS_STAGES.some((item) => item.key === candidate) ? candidate : 'intake';
}

// The XS lane (plan P0-6) has no spec-writer and its approver is a script, so those stages are
// drawn as skipped (dimmed), not pending. A promoted job runs the normal lane and skips nothing.
const XS_SKIPPED = Object.freeze(['spec', 'approve']);

/** `XS` for an XS job, `XS→normal` for one that was promoted, otherwise null. */
export function laneChip(job) {
  if (!isObject(job)) return null;
  if (job.lane === 'xs') return 'XS';
  return job.promoted_from === 'xs' ? 'XS→normal' : null;
}

export function derivePipeline(job) {
  const source = isObject(job) ? job : {};
  const actual = typeof source.stage === 'string' ? source.stage : '';
  const skipped = (item) => source.lane === 'xs' && XS_SKIPPED.includes(item.key);
  if (actual === 'merged') return CANVAS_STAGES.map((item) => ({ ...item, state: skipped(item) ? 'skipped' : 'complete' }));
  const key = mappedStage(source);
  const current = Math.max(0, CANVAS_STAGES.findIndex((item) => item.key === key));
  return CANVAS_STAGES.map((item, index) => ({
    ...item,
    state: skipped(item) ? 'skipped' : index < current ? 'complete' : index > current ? 'pending' :
      (actual === 'needs-human' || actual === 'needs-info' || actual === 'spec-review' || actual === 'rejected' ? 'blocked' : 'active'),
  }));
}

/** Stages that no longer wait: complete, or skipped by the lane. */
const passedOver = (pipeline) => pipeline.filter((item) => item.state === 'complete' || item.state === 'skipped').length;

/** The one card that shows the job worker's cost (it covers intake, spec and build): build once reached, else the first stage the job has. */
function workerHome(pipeline) {
  const build = pipeline.find((item) => item.key === 'build');
  if (build && ['complete', 'active', 'blocked'].includes(build.state)) return 'build';
  return (pipeline.find((item) => item.state !== 'skipped') || pipeline[0]).key;
}

/** The money of a cost that may be unknown: null is "n/a", never $0.00. */
const money = (value) => (Number.isFinite(value) && value >= 0 ? `$${value.toFixed(2)}` : 'n/a');

/** "intake $0.25, spec $0.30, build r1 $0.70, unattributed $0.05" from cost_by_agent.by_stage, or null (an old job has none). */
function workerSplit(costByAgent) {
  const rows = Array.isArray(costByAgent.by_stage) ? costByAgent.by_stage.filter((e) => isObject(e) && typeof e.stage === 'string') : [];
  if (!rows.length) return null;
  const groups = new Map();
  for (const e of rows) {
    const label = Number.isInteger(e.round) && e.round >= 1 ? `${e.stage} r${e.round}` : e.stage;
    const known = Number.isFinite(e.cost) && e.cost >= 0 && groups.get(label) !== null;
    groups.set(label, known ? (groups.get(label) ?? 0) + e.cost : null); // one unknown cost makes the whole group unknown
  }
  const parts = [...groups].map(([label, cost]) => `${label} ${money(cost)}`);
  const lost = costByAgent.unattributed;
  const lostTokens = isObject(lost?.tokens) && Object.values(lost.tokens).some((n) => Number.isFinite(n) && n > 0);
  if (lostTokens || (Number.isFinite(lost?.cost) && lost.cost > 0)) parts.push(`unattributed ${money(lost?.cost)}`);
  return parts.join(', ');
}

/** "role $x.xx, ..." for the roles of one stage, or null when job.cost_by_agent has nothing for it. */
function agentCost(job, stageKey, pipeline) {
  if (!costAvailable(job) || !isObject(job.cost_by_agent) || !isObject(job.cost_by_agent.by_role)) return null;
  const byRole = job.cost_by_agent.by_role;
  const parts = (STAGE_ROLES[stageKey] || [])
    .filter((role) => Object.hasOwn(byRole, role) && Number.isFinite(byRole[role]) && byRole[role] >= 0)
    .map((role) => `${role.replace(/^review-/, '')} $${byRole[role].toFixed(2)}`);
  if (stageKey === workerHome(pipeline) && Object.hasOwn(byRole, 'worker') && Number.isFinite(byRole.worker) && byRole.worker >= 0) {
    parts.push(`worker $${byRole.worker.toFixed(2)} (${workerSplit(job.cost_by_agent) ?? 'intake, spec and build'})`);
  }
  return parts.length ? parts.join(', ') : null;
}

/** "checks 3.0 · waits 2.0 · git 0.5 · other 0.2 min" from job.time_by_kind (job <id> profile), or null. */
export function builderTime(job, text) {
  const t = isObject(job) && isObject(job.time_by_kind) ? job.time_by_kind : null;
  if (!t) return null;
  const parts = [['check', text?.timeCheck || 'checks'], ['wait', text?.timeWait || 'waits'], ['git', text?.timeGit || 'git'], ['other', text?.timeOther || 'other']]
    .filter(([k]) => Number.isFinite(t[k]) && t[k] > 0) // a kind with no time is left out
    .map(([k, label]) => `${label} ${t[k].toFixed(1)}`);
  return parts.length ? `${parts.join(' · ')} ${text?.timeUnit || 'min'}` : null;
}

/** "worker 12.3 min" from job.time_by_kind.worker, a line of its own (never added to the builder's), or null. */
export function workerTime(job, text) {
  const t = isObject(job) && isObject(job.time_by_kind) ? job.time_by_kind.worker : null;
  return Number.isFinite(t) && t > 0 ? `${text?.timeWorker || 'worker'} ${t.toFixed(1)} ${text?.timeUnit || 'min'}` : null;
}

export function stageDetails(job, stageKey, now = Date.now(), text) {
  const source = isObject(job) ? job : {};
  const selected = CANVAS_STAGES.find((item) => item.key === stageKey) || CANVAS_STAGES[0];
  const pipeline = derivePipeline(source);
  const current = pipeline.find((item) => item.key === selected.key);
  const completed = passedOver(pipeline);
  const start = typeof source.started === 'string' ? Date.parse(source.started) : NaN;
  const end = typeof source.finished === 'string' ? Date.parse(source.finished) : NaN;
  const elapsed = Number.isFinite(start) && Number.isFinite(end) && end >= start ? `${Math.floor((end - start) / 60000)}m` : DASH;
  const label = costLabel(source, text);
  const cost = label === '—' ? (text?.costUnavailable || 'Cost unavailable') : label;
  const issue = Number.isInteger(source.issue) && source.issue > 0 ? `#${source.issue}` : DASH;
  const pr = Number.isInteger(source.pr) && source.pr > 0 ? `#${source.pr}` : DASH;
  const agentKey = STAGE_AGENTS[selected.key];
  const agents = isObject(source.agents) ? source.agents : {};
  const models = isObject(source.models) ? source.models : {};
  const agent = agentKey === 'reviewers'
    ? REVIEWERS.filter((name) => Object.hasOwn(agents.reviewers || {}, name)).map((name) => `${name}: ${agents.reviewers[name]}`).join(', ')
    : display((WORKER_STAGES.has(selected.key) && models.worker) || models[agentKey] || agents[agentKey]); // the job worker first, the old role for old jobs
  const reviewers = isObject(agents.reviewers)
    ? REVIEWERS.filter((name) => Object.hasOwn(agents.reviewers, name)).map((name) => `${name}: ${agents.reviewers[name]}`).join(', ') || DASH
    : DASH;
  return {
    key: selected.key, label: selected.label, status: current.state[0].toUpperCase() + current.state.slice(1),
    issue, title: display(source.title), provider: display(source.provider), stage: display(source.stage), progress: `${completed}/${CANVAS_STAGES.length} stages`,
    duration: elapsed, cost, agentCost: agentCost(source, selected.key, pipeline), builderTime: selected.key === 'build' ? builderTime(source, text) : null, workerTime: selected.key === 'build' ? workerTime(source, text) : null, agent, round: number(source.round) && source.round > 0 ? String(source.round) : DASH,
    reviewers, branch: display(source.branch), pr, note: display(source.note),
  };
}

/** The file-name part of a repository name: the same slug `lib/repos.js` writes the per-repository reports with (a name never reaches a path as it is). */
export function repoSlug(name) {
  return String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
}

const MAX_GATE_RETRIES = 10; // a bound for what a board.json can make the drawer ask for

/** The files that belong to one repository of a job with several: its checks report per round, the retried gates and the merge checks. */
export function repoFiles(job, name) {
  if (!isMultiRepo(job) || !jobRepos(job).some((r) => r.name === name)) return [];
  const slug = repoSlug(name);
  const rounds = Math.min(roundsOf(job).length, 50);
  const files = [];
  for (let round = 1; round <= rounds; round += 1) {
    files.push(`round-${round}/checks-${slug}.md`);
    if (round === job.round) {
      const retries = Number.isInteger(job.gate_retries) ? Math.min(Math.max(job.gate_retries, 0), MAX_GATE_RETRIES) : 0;
      for (let k = 1; k <= retries; k += 1) files.push(`round-${round}/gate-fail-${k}-${slug}.md`);
    }
  }
  return [...files, `merge-checks-${slug}.md`];
}

export function artifactFiles(job) {
  const files = ['issue.md', 'intake.md', 'spec.md', 'plan.md', 'build.md'];
  const rows = roundsOf(isObject(job) ? job : {}).slice(0, 50);
  const names = isMultiRepo(job) ? jobRepos(job).map((r) => r.name) : [];
  rows.forEach((row, index) => {
    const round = index + 1;
    // The engine moves build.md into round-N/ when round N+1 starts, so only a finished round has one.
    if (round < job.round) files.push(`round-${round}/build.md`);
    files.push(`round-${round}/checks.md`);
    for (const name of names) files.push(...repoFiles(job, name).filter((f) => f.startsWith(`round-${round}/`) && f.includes('checks-')));
    const reviews = isObject(row.reviews) ? row.reviews : {};
    REVIEWERS.filter((name) => Object.hasOwn(reviews, name)).forEach((name) => files.push(`round-${round}/review-${name}.md`));
  });
  const gateFails = names.flatMap((name) => repoFiles(job, name).filter((f) => f.includes('gate-fail-')));
  files.push(...gateFails, 'decision.md', 'merge-checks.md');
  for (const name of names) files.push(...repoFiles(job, name).filter((f) => f.startsWith('merge-checks-')));
  return files;
}

/** The files of the job as a whole (the Resumen tab): everything but what belongs to one repository. */
export function jobFiles(job) {
  const mine = new Set(isMultiRepo(job) ? jobRepos(job).flatMap((r) => repoFiles(job, r.name)) : []);
  return artifactFiles(job).filter((f) => !mine.has(f));
}

export function isSafeJobId(id) {
  return typeof id === 'string' && /^\d{3}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id);
}

const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** The lane chip of a card as markup (empty for a normal job). It carries `data-visual-check`, so the visual gate checks it for overlap. */
export function laneChipHtml(job) {
  const chip = laneChip(job);
  return chip ? `<span class="lane-chip" data-visual-check>${escapeHTML(chip)}</span>` : '';
}
