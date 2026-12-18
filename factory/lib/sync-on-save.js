// The sync of every job save: after a command saved a job (saveJob in job.js), one bounded and silent attempt sends what
// is pending to each paired workspace, through the same path as `eminzo sync` (sync-send.js: only the repositories the web
// returns as registered, the allowlisted snapshot validated against the contract, the credential only in
// `Authorization: Bearer`, a 401 revokes). It never changes the command's result: nothing on stdout, at most one `sync:`
// line on stderr when a send was tried and failed, and every error is swallowed.
//
// Bounds: the whole attempt (credential, GET /v1/sync/repositories, POST /v1/sync/batches, for every pairing) has
// ON_SAVE_BUDGET_MS; no store or network step starts after it and each one gets only the time that is left. One try per
// request (no retry, no backoff, no Retry-After wait) and at most one batch per workspace, newest `updated` first, so the
// job just saved goes even with a long backlog; what does not fit stays pending for the next save or `eminzo sync`. The
// index is read synchronously before the network. Like `eminzo sync`, it keeps the state of each repository read from
// the web and never sends a repository that waits, was declined or is switched off here; it never sends a request for a
// repository.
//
// Each job goes only to its workspace (sync-send.js eligibleOf): markOnSave, called by saveJob on every save while the
// hook is on, marks a job with the active workspace the first time it sees it with one, but only when its repository is
// registered or pending there and not switched off here (the state the index kept from the web; sync_destination; a mark
// never changes), so a job of a repository that other workspace shares is not tied to this one; a job without a mark takes the active workspace right before the POST of the one batch it enters. With several
// pairings and none active, jobs without a mark stay here and the attempt says nothing about it.
//
// This module has no network code when it loads: sync-send.js, sync-http.js and secret-store.js (and job-snapshot.js,
// which imports job.js back) are loaded with import() only inside syncOnSave, which job.js calls only when
// syncOnSaveEnabled says so.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';

import { claimDestination, confirm, confirmedFor, destinationsFor, indexPath, repoStatesFor } from './index-db.js';
import { activePairing, pairingsFile, readPairings, setBackfill } from './sync-local.js';

export const ON_SAVE_BUDGET_MS = 3000;

/**
 * Whether a save should try to sync (synchronous, cheap, never throws): not with EMINZO_SYNC_ON_SAVE=off, not under the
 * Node test runner unless EMINZO_SYNC_ON_SAVE=on, not with the index off, not without ~/.eminzo/sync.json.
 */
export function syncOnSaveEnabled(env = process.env) {
  try {
    if (env.EMINZO_SYNC_ON_SAVE === 'off') return false;
    if (env.NODE_TEST_CONTEXT && env.EMINZO_SYNC_ON_SAVE !== 'on') return false;
    if (!indexPath(env)) return false;
    return existsSync(pairingsFile(env));
  } catch {
    return false;
  }
}

/**
 * The save hook's mark (synchronous, never throws): when sync.json is readable and a workspace is active, marks `jobRef`
 * (`owner/name#issue` in lower case) with it unless the job has a mark already, and only when the job's repository is
 * `registered` or `pending` in that workspace (the state the index kept from the last GET /v1/sync/repositories) and is not
 * switched off here. An unknown, `declined` or `none` state leaves the job without a mark: it takes one right before the
 * POST of its batch (claimBatch), in the workspace that has the repository registered. Nothing without an active workspace.
 * Tradeoff: the hook reads only the index (states kept by the last `eminzo sync`, `status` or `share`), never the web, so a
 * job saved before any read stays unmarked and goes to the workspace active at its first send; and a stale `registered`
 * state can still mark a job for a workspace that later declined the repository.
 */
export function markOnSave(env, jobRef, at = new Date().toISOString()) {
  try {
    const data = readPairings(env);
    const chosen = activePairing(data);
    if (!chosen) return;
    const ref = String(jobRef);
    const repo = ref.replace(/#\d+$/, '');
    const path = indexPath(env);
    const kept = repoStatesFor(chosen.workspace_id, path)?.get(repo);
    if (!kept || kept.switch === 'off' || (kept.state !== 'registered' && kept.state !== 'pending')) return;
    claimDestination(chosen.workspace_id, [ref], at, path, data.pairings.map((p) => p.workspace_id));
  } catch {
    // best-effort: the job takes its mark on its first send
  }
}

const label = (p) => p.workspace?.slug ?? p.workspace_id;
const byNewest = (a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0);

/**
 * One attempt: `{ attempted, sent, failed }` (attempted: an active pairing was tried; sent: jobs the web took; failed:
 * workspaces that could not be sent to). Never rejects. `fetch`, `now`, `store`, `budgetMs`, `limits` and `err` are for
 * tests; without `store` the system's secure store is used with the time that is left as the timeout of its child.
 */
export async function syncOnSave({
  env = process.env, fetch = globalThis.fetch, now = Date.now, store, budgetMs = ON_SAVE_BUDGET_MS, limits = {},
  err = (text) => process.stderr.write(text),
} = {}) {
  const result = { attempted: false, sent: 0, failed: 0 };
  const problems = [];
  try {
    const start = now();
    const left = () => budgetMs - (now() - start);
    const ms = () => Math.max(1, Math.ceil(left()));
    const late = (pairing) => `${label(pairing)}: the web did not answer within ${budgetMs / 1000} s; the jobs stay pending for the next save or eminzo sync`;

    let data;
    try { data = readPairings(env); } catch { return result; } // a broken sync.json: eminzo sync says so
    const active = data.pairings.filter((p) => !p.revoked);
    const activeId = activePairing(data)?.workspace_id ?? null;
    if (!active.length) return result;

    const send = await import('./sync-send.js');
    const { snapshotSchema } = await import('./job-snapshot.js');
    const { validate } = await import('./json-schema.js');
    const { request } = await import('./sync-http.js');
    const path = indexPath(env);
    try { snapshotSchema(); } catch { return result; }
    const lim = { ...send.LIMITS, ...limits };
    const pool = send.candidates({ path, limits: lim });
    if (!pool.available) return result;
    const marks = send.liveMarks(destinationsFor(path), data);
    if (!marks) return result;

    let secretStore = null;
    for (const pairing of active) {
      if (left() <= 0) { problems.push(late(pairing)); result.failed++; continue; }
      result.attempted = true;
      if (!store && !secretStore) secretStore = (await import('./secret-store.js')).secretStore;
      const found = send.credentialOf(store ?? secretStore({ env, timeoutMs: ms() }), pairing);
      if (!found.credential) { problems.push(found.message); result.failed++; continue; }
      const { credential } = found;
      const http = () => ({ fetch, now, timeoutMs: ms() });
      // A failed answer that came only because the time ran out says so, not "could not be reached".
      const explain = (res, fallback) => (res?.status === 0 && res.error === 'network' && left() <= 0 ? late(pairing) : fallback);

      if (left() <= 0) { problems.push(late(pairing)); result.failed++; continue; }
      const read = await send.readRemote(pairing, credential, { env, http: http(), retry: false });
      if (!read.ok) { problems.push(/could not be reached/.test(read.message) ? explain({ status: 0, error: 'network' }, read.message) : read.message); result.failed++; continue; }
      const confirmed = confirmedFor(pairing.workspace_id, path);
      if (!confirmed) continue; // the index went away: nothing can be recorded, so nothing is sent
      const { states } = send.rememberRemote(pairing, read.remote, { indexPath: path, now });
      const pending = send.pendingOf(send.eligibleOf(pool.jobs, marks, pairing, activeId), read.remote, confirmed, send.offOf(states)).sort(byNewest);
      const priority = pairing.backfill ? 'backfill' : 'live';
      const [whole = []] = send.batchesOf(pending, priority, lim);
      const first = send.claimBatch(whole, marks, pairing, new Date(now()).toISOString(), path, send.knownWorkspaces(data));
      if (!first) { problems.push(`${read.remote.workspace.slug}: the job index is not available (the destination of a job cannot be written); the jobs stay pending`); result.failed++; continue; }
      if (first.length) {
        const batch = { schema_version: 1, batch_id: randomUUID(), priority, events: first.map((j) => j.snapshot) };
        if (validate(snapshotSchema(), batch).length) { problems.push(`${read.remote.workspace.slug}: a batch does not validate against the contract; nothing was sent`); result.failed++; continue; }
        if (left() <= 0) { problems.push(late(pairing)); result.failed++; continue; }
        const named = { ...pairing, workspace: read.remote.workspace };
        const res = await request(pairing.url, 'POST', '/v1/sync/batches', { ...http(), credential, body: JSON.stringify(batch), retry: false });
        if (res.status !== 202) { problems.push(explain(res, send.problem(named, res, '/v1/sync/batches', env, http()).message)); result.failed++; continue; }
        confirm(pairing.workspace_id, first.map((j) => ({ job_ref: j.ref, updated: j.updated })), path);
        result.sent += first.length;
      }
      if (pairing.backfill && whole.length === pending.length) setBackfill(env, pairing.url, pairing.workspace_id, false);
    }
  } catch {
    // best-effort: a failure here never reaches the command
  }
  if (problems.length) {
    try { err(`sync: ${problems.map((p) => String(p).replace(/[\r\n]+/g, ' ')).join('; ')}\n`); } catch { /* stderr gone */ }
  }
  return result;
}
