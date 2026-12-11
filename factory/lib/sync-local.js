// What `eminzo sync` keeps on this machine, never a secret: where the web is (`sync.url`) and the pairings.
//
// sync.url comes from factory/config.local.json (`sync.url`, more specific) or else from ~/.eminzo/config.json (only its
// `sync` key is read). The pairings live in ~/.eminzo/sync.json, outside the job index (rebuilding or deleting the index
// never loses them): `{ "version": 1, "active": { "url", "workspace_id" }, "pairings": [...] }`, one entry per web base URL
// and workspace, written atomically with mode 0600. The credential of each pairing is only in the system's secure store
// (secret-store.js). `active` (optional: an older eminzo drops it) is the workspace this computer's jobs go to: the one
// `eminzo sync use` or the last `eminzo sync login` set; without it, the only pairing that is not revoked (activePairing).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { LOCAL_CONFIG, Refused, effectiveConfig, syncUrlProblem } from './util.js';

export { syncUrlProblem };

const HOME_CONFIG = '~/.eminzo/config.json';
const HOW = `set it in ${LOCAL_CONFIG} or ${HOME_CONFIG} as { "sync": { "url": "https://<your Eminzo web>" } }`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The home folder of `env` (HOME, else USERPROFILE, as indexPath() does). */
export const homeOf = (env = process.env) => env.HOME || env.USERPROFILE || homedir();
export const pairingsFile = (env = process.env) => join(homeOf(env), '.eminzo', 'sync.json');

/** A valid sync.url without a trailing slash: the contract paths (`/api/...`, `/v1/...`) are appended to it. */
export function baseUrl(value) {
  const url = new URL(value);
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * The web to pair with: `{ url, source }` (source `factory/config.local.json` or `~/.eminzo/config.json`), or a Refused
 * that says how to set it. `root` null (not in a factory checkout) reads only the home file.
 */
export function syncUrl({ root, env = process.env } = {}) {
  const bad = (where, why) => new Refused(`sync.url in ${where}: ${why}; ${HOW}`);
  // Only what each person sets counts: the local file (never the team's versioned factory/config.json, which
  // effectiveConfig merges in) and the home file. Each value is checked here, even when its file was validated already.
  const take = (where, sync) => {
    if (!isObject(sync) || Object.keys(sync).length !== 1 || !Object.hasOwn(sync, 'url')) throw bad(where, 'sync must be an object with only "url"');
    const problem = syncUrlProblem(sync.url);
    if (problem) throw bad(where, problem);
    return { url: baseUrl(sync.url), source: where };
  };
  if (root && existsSync(join(root, 'factory/config.json'))) {
    let local;
    try {
      ({ local } = effectiveConfig(root));
    } catch (err) {
      throw new Refused(`${err.message}; sync.url: ${HOW}`);
    }
    if (isObject(local) && local.sync !== undefined) return take(LOCAL_CONFIG, local.sync);
  }
  const file = join(homeOf(env), '.eminzo', 'config.json');
  if (existsSync(file)) {
    let data;
    try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { throw bad(HOME_CONFIG, 'the file is not valid JSON'); }
    if (isObject(data) && data.sync !== undefined) return take(HOME_CONFIG, data.sync);
  }
  throw new Refused(`sync.url is not set, so there is no web to pair with (a sync key in the team's factory/config.json is never used); ${HOW}`);
}

// --- the pairings ------------------------------------------------------------------

// Text from the web is kept and printed without control characters (no terminal escape sequence gets through).
const text = (v, max = 256) => (typeof v === 'string' && v.length <= max ? v.replace(/\p{Cc}/gu, '') : null);
const textOrNull = (v, max = 256) => (v === null ? null : text(v, max));

/** The `workspace` of GET /v1/sync/repositories, copied field by field, or null when it does not fit. */
function workspaceOf(v) {
  if (!isObject(v)) return null;
  const out = { id: text(v.id), slug: text(v.slug), name: text(v.name), kind: ['personal', 'organization'].includes(v.kind) ? v.kind : null };
  return Object.values(out).every((x) => x !== null) ? out : null;
}

/** The `user` of GET /v1/sync/repositories, copied field by field, or null when it does not fit. */
function userOf(v) {
  if (!isObject(v) || text(v.id) === null) return null;
  const names = ['login', 'first_name', 'last_name'];
  if (!names.every((k) => v[k] === undefined || v[k] === null || text(v[k]) !== null)) return null;
  const out = { id: v.id };
  for (const k of names) out[k] = textOrNull(v[k] ?? null);
  return out;
}

/** The `repositories` of GET /v1/sync/repositories (`{ host, owner, name }` each), or null when one does not fit. */
function repositoriesOf(v) {
  if (!Array.isArray(v) || v.length > 10000) return null;
  const out = [];
  for (const r of v) {
    if (!isObject(r) || text(r.host) === null || text(r.owner, 39) === null || text(r.name, 100) === null) return null;
    out.push({ host: r.host, owner: r.owner, name: r.name });
  }
  return out;
}

/**
 * The answer of GET /v1/sync/repositories reduced to what is used (`{ workspace, user, repositories, pending, declined }`,
 * every field copied one by one), or null when it does not have the contract's shape. `pending` (requests waiting for an
 * owner or admin) and `declined` (last decision a decline) have the shape of `repositories`; an older web leaves them out
 * and they are then empty, but present and of another shape they make the answer not the contract. Only `workspace`,
 * `user` and `repositories` are kept in sync.json (saveRemote).
 */
export function remoteOf(body) {
  if (!isObject(body)) return null;
  const workspace = workspaceOf(body.workspace);
  const user = userOf(body.user);
  const repositories = repositoriesOf(body.repositories);
  const pending = body.pending === undefined ? [] : repositoriesOf(body.pending);
  const declined = body.declined === undefined ? [] : repositoriesOf(body.declined);
  return workspace && user && repositories && pending && declined ? { workspace, user, repositories, pending, declined } : null;
}

/** One pairing as stored, rebuilt field by field; null when it is not a pairing (it is then dropped). */
function pairingOf(p) {
  if (!isObject(p) || typeof p.url !== 'string' || syncUrlProblem(p.url) || !UUID.test(String(p.workspace_id))) return null;
  return {
    url: baseUrl(p.url),
    workspace_id: p.workspace_id,
    instance_id: text(p.instance_id),
    paired_at: text(p.paired_at),
    revoked: p.revoked === true,
    revoked_at: p.revoked === true ? text(p.revoked_at) : null,
    backfill: p.backfill === true,
    workspace: workspaceOf(p.workspace),
    user: userOf(p.user),
    repositories: repositoriesOf(p.repositories),
    read_at: text(p.read_at),
  };
}

const same = (p, url, workspaceId) => p.url === url && p.workspace_id === workspaceId;

/** The `active` of sync.json, `{ url, workspace_id }` (a valid URL and a UUID), or null when it is missing or does not fit. */
function activeOf(v) {
  if (!isObject(v) || typeof v.url !== 'string' || syncUrlProblem(v.url) || !UUID.test(String(v.workspace_id))) return null;
  return { url: baseUrl(v.url), workspace_id: v.workspace_id };
}

/**
 * `{ version: 1, active, pairings }` from ~/.eminzo/sync.json (none when the file does not exist; `active` null when it
 * is not set). A broken file is a Refused, never overwritten.
 */
export function readPairings(env = process.env) {
  const file = pairingsFile(env);
  if (!existsSync(file)) return { version: 1, active: null, pairings: [] };
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Refused('~/.eminzo/sync.json is not valid JSON; fix or delete it, then pair again with eminzo sync login'); }
  if (!isObject(data) || data.version !== 1 || !Array.isArray(data.pairings)) {
    throw new Refused('~/.eminzo/sync.json is not a pairing file of this eminzo (version 1); fix or delete it, then pair again with eminzo sync login');
  }
  return { version: 1, active: activeOf(data.active), pairings: data.pairings.map(pairingOf).filter(Boolean) };
}

/**
 * Writes ~/.eminzo/sync.json atomically, mode 0600 (its folder 0700 when this creates it). Never holds a secret.
 * `active` is written only when it names one of the pairings; otherwise it is left out.
 */
export function writePairings(env, data) {
  const file = pairingsFile(env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const pairings = data.pairings.map(pairingOf).filter(Boolean);
  const active = activeOf(data.active);
  const named = active && pairings.some((p) => same(p, active.url, active.workspace_id));
  const body = named ? { version: 1, active, pairings } : { version: 1, pairings };
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Changes the pairing of `url` and `workspaceId` with `fn(pairing)`; nothing when there is none. Returns the new pairing or null. */
function change(env, url, workspaceId, fn) {
  const data = readPairings(env);
  const found = data.pairings.find((p) => same(p, url, workspaceId));
  if (!found) return null;
  fn(found);
  writePairings(env, data);
  return found;
}

/**
 * Adds or replaces the pairing of `url` and `workspace_id` after a login: a new pairing starts a backfill and is not
 * revoked, and its workspace becomes the active one; what was read from the web before is dropped (another person may
 * have paired).
 */
export function upsertPairing(env, { url, workspace_id: workspaceId, instance_id: instanceId, at = new Date().toISOString() }) {
  const data = readPairings(env);
  const entry = {
    url, workspace_id: workspaceId, instance_id: instanceId, paired_at: at, revoked: false, revoked_at: null, backfill: true,
    workspace: null, user: null, repositories: null, read_at: null,
  };
  data.pairings = [...data.pairings.filter((p) => !same(p, url, workspaceId)), entry];
  data.active = { url, workspace_id: workspaceId };
  writePairings(env, data);
  return entry;
}

/** Marks a pairing revoked (its credential got a 401): it is never asked again until a new login. */
export const markRevoked = (env, url, workspaceId, at = new Date().toISOString()) => change(env, url, workspaceId, (p) => { p.revoked = true; p.revoked_at = at; });

export const setBackfill = (env, url, workspaceId, value) => change(env, url, workspaceId, (p) => { p.backfill = value === true; });

/** Keeps the last valid answer of GET /v1/sync/repositories (`remoteOf`) for status when the web cannot be reached. */
export const saveRemote = (env, url, workspaceId, remote, at = new Date().toISOString()) => change(env, url, workspaceId, (p) => {
  p.workspace = remote.workspace;
  p.user = remote.user;
  p.repositories = remote.repositories;
  p.read_at = at;
});

/** The key of a pairing's credential in the secure store: the base URL and the workspace id. */
export const credentialKey = (p) => `${p.url}|${p.workspace_id}`;

/**
 * The pairing this computer's jobs go to (`data` as readPairings returns it), or null: the one `active` names when it is
 * kept and not revoked; else the only pairing that is not revoked. Never one chosen by date or by guess.
 */
export function activePairing(data) {
  const live = (data?.pairings ?? []).filter((p) => !p.revoked);
  const chosen = data?.active ? live.find((p) => same(p, data.active.url, data.active.workspace_id)) : null;
  if (chosen) return chosen;
  return live.length === 1 ? live[0] : null;
}

/** True when there are two or more pairings that are not revoked and none is active: `eminzo sync use` is needed. */
export const needsUse = (data) => (data?.pairings ?? []).filter((p) => !p.revoked).length >= 2 && !activePairing(data);

/** Sets the active workspace in ~/.eminzo/sync.json (atomic, mode 0600). False, writing nothing, when no such pairing is kept. */
export function setActive(env, url, workspaceId) {
  const data = readPairings(env);
  if (!data.pairings.some((p) => same(p, url, workspaceId))) return false;
  data.active = { url, workspace_id: workspaceId };
  writePairings(env, data);
  return true;
}
