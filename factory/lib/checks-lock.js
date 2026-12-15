// The checks slot: ONE full checks run at a time on this computer, across every repository.
//
// Several factories (one per repository of a product) can run at once. The full checks (factory/checks.sh) are the heaviest
// work on the machine, and two at once overload it, so the gate of a job and the base check of a repository each take this
// slot around their checks run, and a job's dependency install takes it when the job first moves to build. Agents are not
// capped, and neither the builder's targeted tests nor a manual nudge take it.
//
// The slot is a lock file, by default ~/.eminzo/checks.lock; EMINZO_CHECKS_LOCK overrides the path ("off" turns the slot off).
// Under the Node test runner it is off unless that variable is set, so tests never touch the home folder. The file holds
// `{pid, repository, job, kind, started}` of the run that has it (kind: "gate" | "base" | "prepare"). The semantics are the base check's
// (lock.js): only a dead holder's lock is taken over, a live one is respected until it is older than the longest a run can last.
//
// Lock order: the per-repository base lock (factory/jobs/.base/lock) first, this slot second. The gate takes only this slot,
// and never while it holds the base lock.
//
// A problem with the lock file itself (a folder that cannot be created) never stops a run: it goes unserialized with one line
// on stderr, because a broken home folder must not stop every factory on the machine.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { repositorySlug } from './index-db.js';
import { lockStaleness, takeFileLock } from './lock.js';

export const DEFAULT_WAIT_MS = 5 * 60 * 1000;
export const DEFAULT_POLL_MS = 2000;
export const MIN_POLL_MS = 50; // never a busy loop
// A full checks run has no timeout in the gate, so a live holder's lock is only judged a reused pid after this long.
export const DEFAULT_MAX_AGE_MS = 4 * 60 * 60 * 1000;

/** The lock file, or null when the slot is off. A pure function of the environment. */
export function checksLockPath(env = process.env) {
  const set = env.EMINZO_CHECKS_LOCK;
  if (set === 'off') return null;
  if (set) return set;
  if (env.NODE_TEST_CONTEXT) return null; // the Node test runner: never write to the home folder
  return join(env.HOME || env.USERPROFILE || homedir(), '.eminzo', 'checks.lock');
}

const number = (value) => {
  const n = Number(value);
  return value !== undefined && value !== '' && value !== null && Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * How long a caller waits for the slot, in milliseconds: EMINZO_CHECKS_WAIT_MS, else `checks.slot_wait_minutes` of
 * factory/config.json, else `fallbackMs` (five minutes).
 */
export function checksSlotWaitMs(config, env = process.env, fallbackMs = DEFAULT_WAIT_MS) {
  const fromEnv = number(env.EMINZO_CHECKS_WAIT_MS);
  if (fromEnv !== null) return fromEnv;
  const minutes = number(config?.checks?.slot_wait_minutes);
  return minutes !== null ? minutes * 60 * 1000 : fallbackMs;
}

/**
 * What `takeChecksSlot` needs for a run of `root`: who it is, how long to wait (EMINZO_CHECKS_WAIT_MS, `checks.slot_wait_minutes`,
 * else `fallbackWaitMs`), how often to look (EMINZO_CHECKS_POLL_MS, two seconds, never under 50 ms) and how old a live holder's lock may
 * be (EMINZO_CHECKS_LOCK_MAX_AGE_MS, else `maxAgeMs`: four hours for the gate, the base check passes its own bound).
 */
export function slotOptions({ root, config, job, kind, env = process.env, fallbackWaitMs = DEFAULT_WAIT_MS, maxAgeMs = DEFAULT_MAX_AGE_MS }) {
  return {
    repository: repositorySlug(config, root),
    job,
    kind,
    waitMs: checksSlotWaitMs(config, env, fallbackWaitMs),
    pollMs: Math.max(MIN_POLL_MS, number(env.EMINZO_CHECKS_POLL_MS) ?? DEFAULT_POLL_MS),
    maxAgeMs: number(env.EMINZO_CHECKS_LOCK_MAX_AGE_MS) ?? maxAgeMs,
  };
}

/** "<repository> <job> since <started>": who has the slot. */
export function holderSentence(holder) {
  if (!holder || typeof holder !== 'object') return 'another run';
  return `${holder.repository ?? 'another repository'} ${holder.job ?? 'a job'} since ${holder.started ?? 'an unknown time'}`;
}

export class ChecksBusy extends Error {
  constructor(holder) {
    super(`waiting for the checks slot held by ${holderSentence(holder)}`);
    this.name = 'ChecksBusy';
    this.holder = holder ?? null;
  }
}

/**
 * Takes the slot, waiting up to `waitMs` for a live holder.
 * `onWait({pid, held})` is called once when it has to wait for a live holder.
 * @param {{file?: string|null, repository: string, job: string, kind: 'gate'|'base'|'prepare', waitMs?: number, pollMs?: number, maxAgeMs?: number, onWait?: Function}} opts
 * @returns {{ok: true, release: () => void}|{ok: false, holder: object|null}}
 */
export function takeChecksSlot({ file = checksLockPath(), repository, job, kind, waitMs = DEFAULT_WAIT_MS, pollMs = DEFAULT_POLL_MS, maxAgeMs = DEFAULT_MAX_AGE_MS, onWait }) {
  const free = { ok: true, release: () => {} };
  if (!file) return free;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  } catch (err) {
    process.stderr.write(`checks slot: not used (${String(err.message).split('\n')[0]})\n`);
    return free;
  }
  const taken = takeFileLock(file, { waitMs, pollMs, maxAgeMs, record: { repository, job, kind }, onWait });
  if (taken.ok) return taken;
  if (taken.error) {
    process.stderr.write(`checks slot: not used (${taken.error.split('\n')[0]})\n`);
    return free;
  }
  return { ok: false, holder: taken.held ?? null };
}

/** Runs `work` holding the slot and releases it whatever happens. Throws ChecksBusy, without running `work`, when the slot stays busy. */
export function withChecksSlot(options, work) {
  const slot = takeChecksSlot(options);
  if (!slot.ok) throw new ChecksBusy(slot.holder);
  try {
    return work(slot);
  } finally {
    slot.release();
  }
}

/**
 * Read-only: who has the slot right now.
 * @returns {{status: 'off'|'free'}|{status: 'busy'|'stale', holder: object|null, file: string}}
 *   `stale` is a lock whose process is gone (the next run takes it over; nothing to do).
 */
export function checksSlotHolder({ file = checksLockPath(), maxAgeMs = DEFAULT_MAX_AGE_MS } = {}) {
  if (!file) return { status: 'off' };
  const judged = lockStaleness(file, maxAgeMs);
  if (judged.ino === undefined) return { status: 'free' };
  return { status: judged.stale ? 'stale' : 'busy', holder: judged.held ?? null, file };
}
