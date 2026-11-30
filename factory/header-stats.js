// The numbers and the name of the dashboard header. Pure functions over the board jobs: no state, no markup. They run in the
// browser (imported by dashboard.js) and in Node (the tests).
import { STAGE_COLUMNS, activeAgents, costAvailable, unknownCost, COST_TEXT_EN } from './activity.js';

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const KNOWN_STAGES = new Set(STAGE_COLUMNS.map(([s]) => s));
const RUNNING_STAGES = new Set(['intake', 'needs-info', 'spec', 'build', 'gate', 'review', 'approve', 'merging']);
/** The stages where the factory waits for a person, in the order of the board's lanes. */
export const WAITING_STAGES = Object.freeze(['needs-info', 'spec-review', 'awaiting-merge', 'needs-human']);
const finiteCost = (j) => (costAvailable(j) ? j.cost_usd : 0);

/** Header counters: total jobs, running (intake through merging), active agents, total cost. */
export function headerStats(jobs) {
  if (!Array.isArray(jobs)) return { total: 0, running: 0, agents: 0, cost: 0 };
  let running = 0, agents = 0, cost = 0;
  for (const job of jobs) {
    if (isObject(job) && (!KNOWN_STAGES.has(job.stage) || RUNNING_STAGES.has(job.stage))) running++;
    agents += activeAgents(job).length;
    cost += finiteCost(job);
  }
  const unknown = jobs.filter(unknownCost).length;
  return { total: jobs.length, running, agents, cost, ...(unknown ? { cost_unavailable: unknown } : {}) };
}

/**
 * The jobs that wait for a person (needs info, spec review, awaiting merge, needs human): how many, and the lane the counter
 * links to. Needs human wins (the engine cannot continue without it); otherwise the first lane of the board that has a job, or null.
 */
export function waitingStats(jobs) {
  const list = Array.isArray(jobs) ? jobs.filter(isObject) : [];
  const count = list.filter((job) => WAITING_STAGES.includes(job.stage)).length;
  const lane = list.some((job) => job.stage === 'needs-human')
    ? 'needs-human'
    : WAITING_STAGES.find((stage) => list.some((job) => job.stage === stage)) ?? null;
  return { count, lane };
}

/** Legacy numeric formatting, with an explicit indicator for unknown subtotals. */
export function formatCost(n, unavailable = 0, text = COST_TEXT_EN) {
  if (unavailable > 0) return n > 0
    ? `$${n.toFixed(2)} + ${(text.costUnavailableCount ?? COST_TEXT_EN.costUnavailableCount).replace('{n}', unavailable)}`
    : (text.costUnavailable ?? COST_TEXT_EN.costUnavailable);
  return `$${(typeof n === 'number' && Number.isFinite(n) ? n : 0).toFixed(2)}`;
}

/** Compact cost parts; null unless a positive cost and an unavailable count exist. */
export function costStatParts(n, unavailable, text = {}) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  if (!Number.isInteger(unavailable) || unavailable <= 0) return null;
  const fill = (t) => t.replace('{n}', unavailable);
  const amount = `$${n.toFixed(2)}`;
  const title = unavailable === 1
    ? (text.costUnavailableTitleOne ?? '1 job with unavailable cost')
    : fill(text.costUnavailableTitle ?? '{n} jobs with unavailable cost');
  const short = fill(text.costUnavailableShort ?? '{n} N/A');
  return { value: `${amount} + ${short}`, amount, short, title, label: `${amount} + ${title}` };
}

/**
 * What the header calls the page: the main repository of the product (`info`: the `product` of /product.json), else the name of
 * the open repository (`repoUrl`: a GitHub URL or `owner/name`, from board.json), else `fallback`. Plain text.
 */
export function brandName(info, repoUrl, fallback) {
  const repos = isObject(info) && Array.isArray(info.repositories) ? info.repositories.filter((r) => isObject(r) && typeof r.repo === 'string') : [];
  const main = isObject(info) && typeof info.main === 'string' ? info.main : '';
  if (main && repos.length) {
    const entry = repos.find((r) => r.repo === main);
    const name = typeof entry?.name === 'string' && entry.name ? entry.name : main.split('/').pop();
    if (name) return name;
  }
  if (typeof repoUrl !== 'string') return fallback;
  const last = repoUrl.trim().replace(/[/\\]+$/, '').replace(/\.git$/, '').split(/[/\\]/).pop();
  return last || fallback;
}
