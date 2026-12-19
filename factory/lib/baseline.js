// `job metrics baseline [--json]`: the numbers to compare Clarify, CodeGraph and Engram against. Read-only, local jobs only.
// Over the finished jobs (merged, rejected) on this machine: cost per merged PR, rounds per job, first-pass yield, and per role the
// median tokens and tool calls from job.json `usage_by_agent`. A job without usage is counted apart, never treated as zero.
// The orchestrator is never split across jobs (docs/codex-costs.md): the caller passes what is known about it.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { costAvailable } from '../activity.js';
import { computeMetrics, median } from './metrics.js';
import { compareJobIds } from './lessons.js';
import { JOB_ID, readText } from './util.js';

const FINISHED = new Set(['merged', 'rejected']);
const FIELDS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens', 'tool_calls'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The job.json of every local job, oldest first, and how many could not be read as JSON. */
function readAll(root) {
  const dir = join(root, 'factory/jobs');
  const jobs = [];
  let unreadable = 0;
  for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => JOB_ID.test(n)).sort(compareJobIds) : []) {
    const text = readText(join(dir, name, 'job.json'));
    if (text === null) continue;
    try {
      const job = JSON.parse(text);
      if (isObject(job)) jobs.push({ ...job, id: name });
      else unreadable += 1;
    } catch {
      unreadable += 1;
    }
  }
  return { jobs, unreadable };
}

/** The roles of a usage_by_agent, or null when the job has no usable usage. */
const rolesOf = (job) => {
  const roles = isObject(job.usage_by_agent) && isObject(job.usage_by_agent.by_role) ? Object.entries(job.usage_by_agent.by_role) : [];
  const valid = roles.filter(([, leaf]) => isObject(leaf));
  return valid.length ? valid : null;
};

/**
 * @param {string} root the main checkout
 * @param {{orchestrator: {claude: {sessions: number, cost_usd: number}, codex: string}}} extra what the caller knows about the orchestrator
 */
export function computeBaseline(root, { orchestrator }) {
  const { jobs, unreadable } = readAll(root);
  const finished = jobs.filter((j) => FINISHED.has(j.stage));
  const merged = finished.filter((j) => j.stage === 'merged');
  const mergedKnown = merged.filter(costAvailable).length;
  const costs = finished.filter(costAvailable).map((j) => j.cost_usd);
  const total = costs.reduce((a, b) => a + b, 0);
  // The existing definitions: rounds per job and the round-1 gate (first-pass yield) come from `job metrics`.
  const m = computeMetrics(root, Infinity);
  const perRole = new Map();
  let withUsage = 0;
  for (const job of finished) {
    const roles = rolesOf(job);
    if (!roles) continue;
    withUsage += 1;
    for (const [role, leaf] of roles) {
      const list = perRole.get(role) ?? [];
      list.push(leaf);
      perRole.set(role, list);
    }
  }
  const by_role = Object.fromEntries([...perRole].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([role, leaves]) => [role, {
    jobs: leaves.length,
    ...Object.fromEntries(FIELDS.map((f) => [f, median(leaves.map((l) => l[f]).filter(Number.isFinite))])),
  }]));
  return {
    jobs: { readable: jobs.length, unreadable, finished: finished.length, merged: merged.length },
    cost: {
      known_jobs: costs.length, unknown_jobs: finished.length - costs.length,
      merged_known_cost: mergedKnown, merged_unknown_cost: merged.length - mergedKnown, total_usd: total,
      // Both sides know their cost: merged jobs of unknown cost are reported apart, not divided into a total that lacks them.
      per_merged_pr_usd: mergedKnown ? total / mergedKnown : null, median_per_job_usd: median(costs),
    },
    rounds_per_job: m.rounds_per_job,
    first_pass_yield: m.gate_pass_round1,
    usage: { jobs_with_usage: withUsage, jobs_without_usage: finished.length - withUsage, by_role },
    orchestrator,
  };
}

const money = (n) => (n === null ? 'n/a' : `$${n.toFixed(2)}`);
const num = (n) => (n === null ? 'n/a' : String(Math.round(n * 10) / 10));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The text form of `computeBaseline`. */
export function baselineText(b) {
  const { jobs: j, cost: c, usage: u } = b;
  const lines = [`baseline: ${plural(j.readable, 'job')} on this machine, ${j.finished} finished, ${j.merged} merged`];
  if (j.unreadable) lines.push(`  ${plural(j.unreadable, 'unreadable job.json')} (skipped)`);
  lines.push(`cost per merged PR: ${money(c.per_merged_pr_usd)} (${money(c.total_usd)} over ${plural(c.known_jobs, 'finished job')} with known cost, divided by ${c.merged_known_cost} merged with known cost; ${c.merged_unknown_cost} merged without cost left out)`);
  lines.push(`cost per job (median): ${money(c.median_per_job_usd)}`);
  lines.push(`rounds per job (median): ${num(b.rounds_per_job.median)} (${plural(b.rounds_per_job.jobs, 'job')})`);
  const fp = b.first_pass_yield;
  lines.push(`first-pass yield (GATE: PASS in round 1): ${fp.passed}/${fp.total}${fp.rate === null ? '' : ` (${Math.round(fp.rate * 1000) / 10}%)`}`);
  lines.push(`usage by role, median per job (${u.jobs_with_usage} finished jobs with usage, without usage: ${u.jobs_without_usage}):`);
  const roles = Object.entries(u.by_role);
  for (const [role, v] of roles) {
    lines.push(`  ${role} (${plural(v.jobs, 'job')}): input ${num(v.input_tokens)}, output ${num(v.output_tokens)}, cache read ${num(v.cache_read_tokens)}, cache write ${num(v.cache_creation_tokens)}, tool calls ${num(v.tool_calls)}`);
  }
  if (!roles.length) lines.push('  n/a (no finished job has usage_by_agent; run `job <id> sync` while its transcripts exist)');
  const o = b.orchestrator;
  lines.push(`orchestrator (apart, never split across jobs): Claude ${plural(o.claude.sessions, 'session')}, ${money(o.claude.cost_usd)} (upper bound); Codex: ${o.codex}`);
  return lines.join('\n');
}
