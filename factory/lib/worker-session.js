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

/** How many session records a job keeps; the attempt counter (`job.attempt.n`) is what counts every worker ever started. */
export const SESSIONS_KEPT = 20;

/** The number of the attempt the job is at; a job from before attempts counts the sessions it recorded. */
export const attemptNumber = (job) => (Number.isInteger(job.attempt?.n) ? job.attempt.n : undefined);

/** The tag the stage output must carry: the attempt number with the stage and round the job is at; undefined for a job from before attempts. */
export const attemptTag = (job) => (attemptNumber(job) === undefined ? undefined : `${attemptNumber(job)}/${job.stage}/${job.round ?? 0}`);

/** The next attempt: one more than the last, for the stage and round the worker starts at. */
export function nextAttempt(job, { reason, at }) {
  return { n: (attemptNumber(job) ?? sessionsOf(job).length) + 1, stage: job.stage, round: job.round ?? null, reason, at };
}

/** `job.worker_sessions` with one more record, the last SESSIONS_KEPT kept; the older ones are copied as they are. */
export function recordSession(job, { reason, model, provider, at }) {
  const record = { stage: job.stage, round: job.round ?? null, model: model ?? null, provider: provider ?? null, reason, at };
  return [...sessionsOf(job), record].slice(-SESSIONS_KEPT);
}

/**
 * How continuous the job's worker was: `{ attempts, recreations, reasons, sessions }`, or null when the job has no worker record.
 * Every attempt after the first is a recreation (a job from before attempts counts its sessions instead); `reasons` counts the
 * recorded sessions that are not the first, and `sessions` are the records as stored, each with the model it ran with (never rewritten).
 * A session id is not recorded by the engine, so none is reported.
 */
export function continuityOf(job) {
  const sessions = sessionsOf(job);
  const attempts = attemptNumber(job) ?? (sessions.length || undefined);
  if (attempts === undefined) return null;
  const reasons = {};
  for (const s of sessions) if (typeof s.reason === 'string' && s.reason !== 'first') reasons[s.reason] = (reasons[s.reason] ?? 0) + 1;
  return { attempts, recreations: Math.max(0, attempts - 1), reasons, sessions: sessions.map((s) => ({ ...s })) };
}

/** When each worker attempt started, `[{n, at}]` oldest first, from the retained session records and the attempt counter; [] when it cannot be told. */
export function attemptStarts(job) {
  const sessions = sessionsOf(job);
  const n = attemptNumber(job);
  if (n === undefined || !sessions.length || n < sessions.length) return [];
  return sessions.map((s, i) => ({ n: n - (sessions.length - 1 - i), at: s.at }));
}
