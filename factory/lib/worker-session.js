// The worker's model policy and sessions (worker-first). One worker per job; its session is continued across stages, and only a
// real need starts a new one. The model only ESCALATES: a live session is never downgraded, and a past session record is never
// rewritten. The orchestrator asks `job <id> worker` before every stage and records every fresh worker with `worker started`.
import { providerConfig } from './route.js';

/** Why a fresh worker was started; anything else is refused. `stage`: the runtime cannot continue a subagent, so each stage and round starts a fresh worker (allowed any time). */
export const SESSION_REASONS = Object.freeze(['first', 'lost-session', 'runtime', 'model-escalation', 'isolation', 'recovery', 'stage']);

const sessionsOf = (job) => (Array.isArray(job.worker_sessions) ? job.worker_sessions.filter((s) => s && typeof s === 'object') : []);

/** The provider's high-risk builder model, or null when its builder entry is a single model for every risk. */
function highBuilder(config, provider) {
  const entry = providerConfig(config, provider).routing.builder;
  return typeof entry?.high === 'string' && entry.high.trim() ? entry.high : null;
}

/**
 * What the orchestrator does with the worker for the job's current stage:
 * `{ model, session: 'keep' }` or `{ model, session: 'new', reason }` (`first`, `runtime` or `model-escalation`).
 * The required model is the job's routed builder model. A session is replaced to ESCALATE to the high-risk builder model, or
 * because the job now runs on another provider than the last session did (`runtime`); it is never downgraded.
 */
export function sessionPlan(job, config, provider) {
  const sessions = sessionsOf(job);
  const current = sessions.at(-1) ?? null;
  const required = job.agents?.builder ?? job.models?.worker ?? null;
  if (!current) return { model: required, session: 'new', reason: 'first' };
  if (typeof current.provider === 'string' && current.provider !== provider) return { model: required, session: 'new', reason: 'runtime' };
  const high = highBuilder(config, provider);
  if (required && high && required === high && current.model !== high) return { model: high, session: 'new', reason: 'model-escalation' };
  return { model: current.model ?? required, session: 'keep' };
}

/** Why `reason` cannot be recorded for this plan, or null: `first`, `runtime` and `model-escalation` must be what the plan asks for. */
export function reasonProblem(reason, plan) {
  if (reason === 'first' && plan.reason !== 'first') return 'a worker session exists already; record first only for the first one';
  if (['runtime', 'model-escalation'].includes(reason) && !(plan.session === 'new' && plan.reason === reason)) {
    return `${reason} does not apply: the plan for this worker is ${plan.session === 'keep' ? 'keep the session' : `a new session (${plan.reason})`}`;
  }
  return null;
}

/** `job.worker_sessions` with one more record; the older ones are copied as they are. */
export function recordSession(job, { reason, model, provider, at }) {
  const record = { stage: job.stage, round: job.round ?? null, model: model ?? null, provider: provider ?? null, reason, at };
  return [...sessionsOf(job), record];
}
