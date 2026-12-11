// `eminzo sync` (send) and `eminzo sync status`: what is pending for each paired workspace and sending it.
//
// For each pairing that is not revoked: GET /v1/sync/repositories (who and which repositories; the answer is kept in
// ~/.eminzo/sync.json for status), the snapshots of the jobs of those repositories from the local index (readSnapshots,
// the same allowlist as --dry-run), one per job (the latest `updated`), only the ones the workspace has not confirmed, in
// batches of at most 100 events and 1 MiB, POST /v1/sync/batches. A 202 confirms every event of the batch (a rejected
// one too: it is not sent again). A 401 marks the pairing revoked (never retried); a 404 is a wrong sync.url; any other
// 4xx, or retries used up, stops that workspace for this run and leaves its jobs pending. During a backfill (after a
// pairing) batches go with priority "backfill" and a pause between them; a run that leaves nothing pending ends it.
//
// What the workspace decided about each repository (GET: `repositories`, `pending`, `declined`) is kept in the index
// (sync_repository) on every read. Only registered repositories send, and never one switched off here (`eminzo sync
// share --off`): the work of a repository that waits, was declined, is not registered or is off stays on this computer
// and is computed again on each run (there is no queue to drop). Before the batches, a repository shared from this
// computer (switch on, registered or pending) whose `related_repos` changed on its base branch gets the new list
// (sync-share.js, loaded with import() only then).
//
// Each job goes to one workspace only (sync_destination in the index): the one it is marked with, whatever the state of
// that workspace or of its repository there; a job without a mark goes only to the active workspace (sync-local.js
// activePairing) and takes its mark right before the POST of its batch. With several pairings and none active, jobs without
// a mark stay here and one line asks for `eminzo sync use`.
import { randomUUID } from 'node:crypto';

import {
  claimDestination, confirm, confirmedFor, destinationsFor, indexPath as defaultIndexPath, recordRemoteStates, recordShared,
  remoteState, repoStatesFor,
} from './index-db.js';
import { snapshotSchema } from './job-snapshot.js';
import { validate } from './json-schema.js';
import { errorCode, realSleep, request } from './sync-http.js';
import {
  activePairing, credentialKey, markRevoked, needsUse, readPairings, remoteOf, saveRemote, setBackfill,
} from './sync-local.js';
import { activeView } from './sync-use.js';
import { readSnapshots } from './sync.js';

export const LIMITS = Object.freeze({ events: 100, bytes: 1048576 });
export const PAUSE_MS = 1000;

const byteLength = (text) => Buffer.byteLength(text, 'utf8');

/** `owner/name#issue` in lower case: the identity of a job in the web. */
const jobRef = (snapshot) => `${snapshot.job.repo.owner}/${snapshot.job.repo.name}#${snapshot.job.issue}`.toLowerCase();

/**
 * The jobs that could be sent, from the index: one per job_ref (the row with the latest `updated`), each with its event,
 * its size and its repository. Invalid and skipped ones are reported with `report(repo, text)` and left out. Null when the index is
 * unavailable (with the reason).
 */
export function candidates({ path, report = () => {}, limits = LIMITS }) {
  const result = readSnapshots({ path });
  if (!result.available) return { available: false, reason: result.reason };
  const repoOf = (key) => key.split('#')[0].toLowerCase();
  for (const { key, reason } of result.skipped) report(repoOf(key), `skipped ${key}: ${reason}`);
  const latest = new Map();
  for (const item of result.snapshots) {
    const ref = jobRef(item.snapshot);
    const seen = latest.get(ref);
    if (!seen || item.snapshot.job.updated > seen.snapshot.job.updated) latest.set(ref, item);
  }
  const jobs = [];
  for (const [ref, { key, snapshot, errors }] of latest) {
    if (errors.length) { report(repoOf(key), `invalid ${key}: ${errors.map((e) => `${e.path || '/'} (${e.keyword})`).join(', ')}`); continue; }
    const text = JSON.stringify(snapshot);
    // The largest envelope ("backfill" priority) must fit around it.
    if (byteLength(text) + envelopeBytes('backfill') > limits.bytes) { report(repoOf(key), `skipped ${key}: the snapshot is larger than a batch may be`); continue; }
    jobs.push({ ref, repo: `${snapshot.job.repo.owner}/${snapshot.job.repo.name}`.toLowerCase(), updated: snapshot.job.updated, snapshot, text });
  }
  jobs.sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  return { available: true, jobs };
}

/** The bytes of a batch with no events (`events: []`): a batch is that plus its events and the commas between them. */
const envelopeBytes = (priority) => byteLength(JSON.stringify({ schema_version: 1, batch_id: '00000000-0000-4000-8000-000000000000', priority, events: [] }));

const slugsOf = (list) => new Set((Array.isArray(list) ? list : []).filter((r) => r.host === 'github.com').map((r) => `${r.owner}/${r.name}`.toLowerCase()));
const unconfirmed = (j, confirmed) => !confirmed.has(j.ref) || j.updated > confirmed.get(j.ref);

/**
 * The jobs that may go to `pairing`: the ones marked with its workspace (`marks`: Map<job_ref, workspace_id>) and, when
 * its workspace is the active one (`activeId`, null when none), the ones without a mark.
 */
export function eligibleOf(jobs, marks, pairing, activeId) {
  return jobs.filter((j) => {
    const mark = marks.get(j.ref);
    return mark === undefined ? activeId !== null && pairing.workspace_id === activeId : mark === pairing.workspace_id;
  });
}

/**
 * Before the POST of a batch to `pairing`: marks its jobs without a mark with the pairing's workspace (the batch goes only
 * to the active one, so it is that) and returns the jobs of the batch whose mark is now that workspace (a job another
 * process marked with another workspace meanwhile is left out). Null when the marks cannot be written: the batch must not
 * go. `marks` is updated.
 */
export function claimBatch(page, marks, pairing, at, indexPath) {
  const unmarked = page.filter((j) => !marks.has(j.ref)).map((j) => j.ref);
  if (unmarked.length) {
    const mine = claimDestination(pairing.workspace_id, unmarked, at, indexPath);
    if (!mine) return null;
    for (const ref of unmarked) marks.set(ref, mine.has(ref) ? pairing.workspace_id : null);
  }
  return page.filter((j) => marks.get(j.ref) === pairing.workspace_id);
}

/** The line `eminzo sync` writes when no workspace is active and several are paired. */
export const NEEDS_USE = 'sync: this computer is paired with several workspaces and none is active, so jobs without a workspace stay here; choose one with eminzo sync use <workspace> (eminzo sync status lists them)';

/**
 * The jobs registered for this workspace and not confirmed by it (or confirmed with an older `updated`), leaving out the
 * repositories in `off` (switched off on this computer).
 */
export function pendingOf(jobs, remote, confirmed, off = new Set()) {
  const registered = slugsOf(remote.repositories);
  return jobs.filter((j) => registered.has(j.repo) && !off.has(j.repo) && unconfirmed(j, confirmed));
}

/**
 * The jobs that wait for the workspace: not confirmed, of repositories in `remote.pending` that are not registered and
 * not in `off`.
 */
export function waitingOf(jobs, remote, confirmed, off = new Set()) {
  const registered = slugsOf(remote.repositories);
  const waiting = slugsOf(remote.pending);
  return jobs.filter((j) => waiting.has(j.repo) && !registered.has(j.repo) && !off.has(j.repo) && unconfirmed(j, confirmed));
}

/** The repositories switched off in a `repoStatesFor` map. */
export const offOf = (states) => new Set([...(states ?? new Map())].filter(([, s]) => s.switch === 'off').map(([repo]) => repo));

/**
 * After a valid GET: keeps the state of each repository in the index and returns the repositories switched off here.
 * Never throws.
 */
export function rememberRemote(pairing, remote, { indexPath, now }) {
  recordRemoteStates(pairing.workspace_id, remote, new Date(now()).toISOString(), indexPath);
  return { states: repoStatesFor(pairing.workspace_id, indexPath) ?? new Map() };
}

/**
 * Sends the new `related` list of each repository shared from this computer (shared_at set, switch on, registered or
 * pending in `remote`) whose `related_repos` on the base branch differ from the last list the web accepted. Only
 * `eminzo sync` calls it (never the save hook). `{ failed, revoked }`; a 401 revokes the pairing.
 */
async function resendRelated({ pairing, credential, remote, states, indexPath, env, http, say }) {
  const due = [...states].filter(([repo, s]) => s.shared_at && s.switch === 'on' && ['registered', 'pending'].includes(remoteState(remote, repo)));
  if (!due.length) return { failed: false, revoked: false };
  const share = await import('./sync-share.js');
  const named = { ...pairing, workspace: remote.workspace };
  let failed = false;
  for (const [repo, kept] of due) {
    const related = share.relatedAtBase(repo, indexPath);
    if (related === null || JSON.stringify(related) === JSON.stringify(kept.related)) continue;
    const res = await share.requestRepository(pairing, credential, { repository: repo, related }, http);
    const accepted = share.acceptedOf(res);
    if (accepted) {
      recordShared(pairing.workspace_id, repo, { state: accepted.status === 'pending' ? 'pending' : 'registered', related, at: new Date(http.now()).toISOString() }, indexPath);
      continue;
    }
    if (res.status === 401) {
      say(`sync: ${problem(named, res, share.REQUESTS_PATH, env, http).message}`);
      return { failed: true, revoked: true };
    }
    failed = true;
    const why = res.status ? `${res.status} ${errorCode(res)}` : (res.error ?? 'network');
    say(`sync: ${label(named)}: the new related_repos of ${repo} could not be sent (${why}); the next eminzo sync tries again`);
  }
  return { failed, revoked: false };
}

/** Splits the jobs into batches of at most `limits.events` events and `limits.bytes` bytes of JSON. */
export function batchesOf(jobs, priority, limits = LIMITS) {
  const base = envelopeBytes(priority);
  const out = [];
  let current = [];
  let size = base;
  for (const job of jobs) {
    const add = byteLength(job.text) + (current.length ? 1 : 0);
    if (current.length && (current.length >= limits.events || size + add > limits.bytes)) {
      out.push(current);
      current = [];
      size = base;
    }
    size += byteLength(job.text) + (current.length ? 1 : 0);
    current.push(job);
  }
  if (current.length) out.push(current);
  return out;
}

const label = (p) => p.workspace?.slug ?? p.workspace_id;

/**
 * Reads GET /v1/sync/repositories for a pairing: `{ ok: true, remote }`, or `{ ok: false, revoked, message }`. A 401 marks
 * the pairing revoked. The answer is kept in sync.json.
 */
export async function readRemote(pairing, credential, { env, http, retry = true }) {
  const res = await request(pairing.url, 'GET', '/v1/sync/repositories', { ...http, credential, retry });
  if (res.status === 200) {
    const remote = remoteOf(res.body);
    if (!remote) return { ok: false, message: `${pairing.url} answered GET /v1/sync/repositories with something that is not the contract; check sync.url` };
    saveRemote(env, pairing.url, pairing.workspace_id, remote, new Date(http.now()).toISOString());
    return { ok: true, remote };
  }
  return { ok: false, ...problem(pairing, res, '/v1/sync/repositories', env, http) };
}

/** What a failed answer means for a pairing (and the revocation of a 401). */
export function problem(pairing, res, path, env, http) {
  const name = label(pairing);
  if (res.status === 401) {
    markRevoked(env, pairing.url, pairing.workspace_id, new Date(http.now()).toISOString());
    return { revoked: true, message: `${name}: the web refused this computer's credential (401: revoked, or the person is no longer a member); nothing more goes to it. Pair again with eminzo sync login` };
  }
  if (res.status === 404) return { message: `${name}: ${pairing.url} answered 404 (not_found) to ${path}: sync.url is not the address of the Eminzo web; fix sync.url and pair again with eminzo sync login. The jobs stay pending` };
  if (res.error === 'redirect') return { message: `${name}: ${pairing.url} answered with a redirect, which eminzo does not follow; set sync.url to the final address and pair again. The jobs stay pending` };
  if (res.status === 0) return { message: `${name}: ${pairing.url} could not be reached; the jobs stay pending for the next eminzo sync` };
  return { message: `${name}: the web answered ${res.status} (${errorCode(res)}) to ${path}; the jobs stay pending for the next eminzo sync` };
}

/**
 * The credential of a pairing: `{ credential }`, or `{ message }` that says which of three things happened. Only a missing
 * item asks for a new pairing: a store that is not installed or does not answer would refuse the pairing too.
 */
export function credentialOf(store, pairing) {
  const name = label(pairing);
  if (!store?.available) {
    return { message: `${name}: this computer has no secure store eminzo can use (${store?.missing ?? 'unknown'} was not found); install or repair it, then run eminzo sync again. The jobs stay pending` };
  }
  let credential;
  try {
    credential = store.get(credentialKey(pairing));
  } catch {
    return { message: `${name}: the secure store did not respond (is it locked, or is there no desktop session?); run eminzo sync again when it is available. The jobs stay pending` };
  }
  if (!credential) return { message: `${name}: its credential is not in the secure store of this computer; pair again with eminzo sync login` };
  return { credential };
}

/**
 * Sends what is pending to every paired workspace that is not revoked. Returns the exit status: 0 when no workspace
 * failed, 1 when there is no pairing, the index is unavailable or a workspace failed.
 */
export async function sendPending({
  env = process.env, fetch = globalThis.fetch, sleep = realSleep, random = Math.random, now = Date.now, store,
  indexPath = defaultIndexPath(env), limits = {}, pauseMs = PAUSE_MS, err = () => {},
}) {
  const say = (text) => err(`${text}\n`);
  const lim = { ...LIMITS, ...limits };
  const http = { fetch, sleep, random, now };
  const data = readPairings(env);
  const all = data.pairings;
  const active = all.filter((p) => !p.revoked);
  const activeId = activePairing(data)?.workspace_id ?? null;
  if (!all.length) { say('sync: this computer is not paired with any workspace; run eminzo sync login first'); return 1; }
  if (!active.length) { say('sync: every pairing of this computer was revoked; pair again with eminzo sync login'); return 1; }
  try { snapshotSchema(); } catch (e) { say(`sync: the pinned job.snapshot contract cannot be used (${String(e.message).split('\n')[0]})`); return 1; }
  // A job that cannot be sent is reported only when its repository is registered in a workspace read in this run:
  // the index holds every repository of the machine, and the others would only be noise.
  const notes = [];
  const registeredAnywhere = new Set();
  const pool = candidates({ path: indexPath, report: (repo, text) => notes.push({ repo, text }), limits: lim });
  if (!pool.available) { say(`sync: the job index is not available (${pool.reason})`); return 1; }
  const marks = destinationsFor(indexPath);
  if (!marks) { say('sync: the job index is not available (the destination of each job cannot be read)'); return 1; }
  if (needsUse(data)) say(NEEDS_USE);

  let failed = false;
  for (const pairing of active) {
    const found = credentialOf(store, pairing);
    if (!found.credential) { say(`sync: ${found.message}`); failed = true; continue; }
    const { credential } = found;
    const read = await readRemote(pairing, credential, { env, http });
    if (!read.ok) { say(`sync: ${read.message}`); failed = true; continue; }
    const name = read.remote.workspace.slug;
    for (const r of read.remote.repositories) registeredAnywhere.add(`${r.owner}/${r.name}`.toLowerCase());
    const { states } = rememberRemote(pairing, read.remote, { indexPath, now });
    const resent = await resendRelated({ pairing, credential, remote: read.remote, states, indexPath, env, http, say });
    if (resent.failed) failed = true;
    if (resent.revoked) continue;
    const confirmed = confirmedFor(pairing.workspace_id, indexPath);
    if (!confirmed) { say(`sync: ${name}: the job index is not available`); failed = true; continue; }
    const pending = pendingOf(eligibleOf(pool.jobs, marks, pairing, activeId), read.remote, confirmed, offOf(states));
    const priority = pairing.backfill ? 'backfill' : 'live';
    const pages = batchesOf(pending, priority, lim);
    let sent = 0;
    let posted = 0;
    let rejected = 0;
    let stopped = false;
    for (let i = 0; i < pages.length; i++) {
      if (i > 0 && pairing.backfill) await sleep(pauseMs);
      const page = claimBatch(pages[i], marks, pairing, new Date(now()).toISOString(), indexPath);
      if (!page) { say(`sync: ${name}: the job index is not available (the destination of a job cannot be written); nothing more goes to this workspace in this run`); stopped = true; break; }
      if (!page.length) continue;
      const batch = { schema_version: 1, batch_id: randomUUID(), priority, events: page.map((j) => j.snapshot) };
      if (validate(snapshotSchema(), batch).length) { say(`sync: ${name}: a batch does not validate against the contract; nothing was sent`); stopped = true; break; }
      const body = JSON.stringify(batch);
      const res = await request(pairing.url, 'POST', '/v1/sync/batches', { ...http, credential, body });
      if (res.status !== 202) { say(`sync: ${problem({ ...pairing, workspace: read.remote.workspace }, res, '/v1/sync/batches', env, http).message}`); stopped = true; break; }
      confirm(pairing.workspace_id, page.map((j) => ({ job_ref: j.ref, updated: j.updated })), indexPath);
      sent += page.length;
      posted++;
      rejected += Array.isArray(res.body?.rejected) ? res.body.rejected.length : 0;
    }
    if (stopped) { failed = true; continue; }
    if (pairing.backfill) setBackfill(env, pairing.url, pairing.workspace_id, false);
    if (!posted) { say(`sync: ${name}: nothing pending`); continue; }
    say(`sync: ${name}: ${sent} job${sent === 1 ? '' : 's'} sent in ${posted} batch${posted === 1 ? '' : 'es'}${rejected ? ` (${rejected} not accepted by the web: their repository is not registered)` : ''}${pairing.backfill ? ' (backfill done)' : ''}`);
  }
  for (const { repo, text } of notes) if (registeredAnywhere.has(repo)) say(text);
  return failed ? 1 : 0;
}

/**
 * The state of every pairing for `eminzo sync status` (the desktop reads it): who and where, whether it was revoked,
 * whether the web answered now, how many jobs are pending (switched-off repositories left out) and whether a backfill
 * is under way; and, per repository with jobs in the index or a row in sync_repository, its state (`registered`,
 * `pending`, `declined`, `none`; the ones kept in the index when the web does not answer), its switch and how many jobs
 * wait for the workspace (`waiting`, summed for the workspace). A revoked pairing is never asked; a 401 marks it
 * revoked. Each job counts only for the workspace it goes to (eligibleOf): `pending` and `waiting` leave out the jobs
 * marked with another workspace and, for a workspace that is not active, the jobs without a mark. `active` (root: the
 * active workspace or null; per workspace: a boolean), `needs_use` and `marked` (the jobs marked with that workspace that
 * it has not confirmed, whatever the state of the pairing or the repository; null when the index is unavailable) are
 * additive. Never holds a secret.
 */
export async function status({
  env = process.env, fetch = globalThis.fetch, sleep = realSleep, random = Math.random, now = Date.now, store,
  indexPath = defaultIndexPath(env),
}) {
  const http = { fetch, sleep, random, now };
  const data = readPairings(env);
  const pairings = data.pairings;
  const chosen = activePairing(data);
  const activeId = chosen?.workspace_id ?? null;
  let pool = null;
  const jobs = () => {
    pool ??= candidates({ path: indexPath });
    return pool.available ? pool.jobs : null;
  };
  let marks;
  const marksOf = () => {
    if (marks === undefined) marks = jobs() ? destinationsFor(indexPath) : null;
    return marks;
  };
  const workspaces = [];
  for (const pairing of pairings) {
    let current = pairing;
    let reachable = false;
    let revoked = pairing.revoked;
    let remote = null;
    if (!revoked) {
      const { credential } = credentialOf(store, pairing);
      if (credential) {
        const read = await readRemote(pairing, credential, { env, http, retry: false });
        if (read.ok) {
          reachable = true;
          remote = read.remote;
          current = { ...pairing, workspace: read.remote.workspace, user: read.remote.user, repositories: read.remote.repositories };
          recordRemoteStates(pairing.workspace_id, remote, new Date(now()).toISOString(), indexPath);
        } else if (read.revoked) {
          revoked = true;
          reachable = true;
        }
      }
    }
    const states = repoStatesFor(pairing.workspace_id, indexPath);
    const off = offOf(states);
    const all = jobs();
    const mapped = marksOf();
    const scoped = all && mapped ? eligibleOf(all, mapped, pairing, activeId) : null;
    const seen = all && mapped ? confirmedFor(pairing.workspace_id, indexPath) : null;
    const confirmed = revoked || !scoped ? null : seen;
    // Without an answer now, the states kept in the index (and the registered list kept in sync.json) stand in for it.
    const view = remote ?? {
      repositories: current.repositories ?? [],
      pending: [...(states ?? new Map())].filter(([, s]) => s.state === 'pending').map(([repo]) => ({ host: 'github.com', owner: repo.split('/')[0], name: repo.split('/')[1] })),
    };
    const waiting = confirmed ? waitingOf(scoped, view, confirmed, off) : null;
    const names = new Set([...(all ?? []).map((j) => j.repo), ...(states ?? new Map()).keys()]);
    const repositories = [...names].sort().map((repo) => ({
      repo,
      state: remote ? remoteState(remote, repo) : (states?.get(repo)?.state ?? null),
      switch: states?.get(repo)?.switch ?? null,
      waiting: waiting ? waiting.filter((j) => j.repo === repo).length : null,
    }));
    workspaces.push({
      url: pairing.url,
      workspace: current.workspace ?? null,
      person: current.user ?? null,
      instance_id: pairing.instance_id,
      revoked,
      reachable,
      pending: revoked || !current.repositories || !confirmed ? null : pendingOf(scoped, { repositories: current.repositories }, confirmed, off).length,
      backfill: pairing.backfill,
      waiting: waiting ? waiting.length : null,
      repositories,
      active: chosen !== null && chosen.url === pairing.url && chosen.workspace_id === pairing.workspace_id,
      marked: seen ? all.filter((j) => mapped.get(j.ref) === pairing.workspace_id && unconfirmed(j, seen)).length : null,
    });
  }
  return { paired: workspaces.some((w) => !w.revoked), active: activeView(chosen), needs_use: needsUse(data), workspaces };
}
