// `eminzo sync share [--off] <owner/name>...`: asks the paired workspace for repositories (a member) or shares them (an
// owner or admin), and keeps the local switch of each repository in the job index (sync_repository, index-db.js).
//
// One POST /v1/sync/repository-requests per repository, with the instance credential only in `Authorization: Bearer` and
// a body built field by field: `{ "repository": "owner/name", "related": ["owner/other", ...] }` and nothing else (never a
// description, a local path or a host). `related` comes from the `related_repos` of the factory/config.json committed on
// the base branch of the repository's checkout on this computer (the `base` ref of its working-tree config, read with
// `git show`, never fetched; config.local.json is never read); without a checkout, a readable ref or a file whose `repo`
// is that repository, the request goes without it. `--off` asks nothing: it only switches the repositories off.
//
// share needs exactly one pairing that is not revoked (the workspace is the one of the credential). stdout is one JSON
// object, also when it refuses: `{ paired, error, workspace, results: [{ repo, switch, status, error, related, product,
// stays, suggestions }] }`. stderr has one line per problem, never the credential. Exit 0 when every request got a 200 or
// 201 (or with --off), 1 otherwise. Loaded with import() by sync.js; sync-send.js loads it for the resend of `related`.
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { indexPath as defaultIndexPath, recordShared, setSwitch } from './index-db.js';
import { readIndex } from './index-read.js';
import { RELATED_REPOS_MAX, mainRepoSlug, validRelatedRepos } from './related-repos.js';
import { errorCode, realSleep, request } from './sync-http.js';
import { readPairings } from './sync-local.js';
import { credentialOf, problem } from './sync-send.js';
import { baseRef, run } from './util.js';

export const REQUESTS_PATH = '/v1/sync/repository-requests';
const ACCEPTED = ['registered', 'pending', 'already_registered'];
// A ref git reads as a revision, never as an option: no leading `-`, no `..`, no spaces or special characters.
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Text from the web is printed without control characters (no terminal escape sequence gets through).
const clean = (v, max = 256) => (typeof v === 'string' && v.length <= max ? v.replace(/\p{Cc}/gu, '') : null);

/**
 * The `related_repos` of `repo` on the base branch of its checkout: the `owner/name` of the valid entries, in lower case,
 * without duplicates or the repository itself, sorted, at most RELATED_REPOS_MAX; `[]` when the file lists none. Null
 * when there is no checkout in the index, its config has no valid `base`, the ref or the file cannot be read, or the
 * file's `repo` is another repository. Never throws.
 */
export function relatedAtBase(repo, path) {
  try {
    const slug = String(repo).toLowerCase();
    const read = readIndex(path, (db) => db.prepare('SELECT local_path FROM repository WHERE id = ?').get(slug));
    const local = read.available ? read.value?.local_path : null;
    if (typeof local !== 'string' || !isAbsolute(local)) return null;
    let base;
    try { ({ base } = baseRef(JSON.parse(readFileSync(join(local, 'factory/config.json'), 'utf8')))); } catch { return null; }
    if (!SAFE_REF.test(base) || base.includes('..')) return null;
    const res = run('git', ['-C', local, 'show', '--no-textconv', `${base}:factory/config.json`], { timeout: 10000, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (res.error || res.status !== 0) return null;
    let team;
    try { team = JSON.parse(res.stdout); } catch { return null; }
    if (mainRepoSlug(team) !== slug) return null;
    const list = [...new Set(validRelatedRepos(team).map((r) => r.repo.toLowerCase()))].filter((r) => r !== slug).sort();
    return list.slice(0, RELATED_REPOS_MAX);
  } catch {
    return null;
  }
}

/**
 * POST /v1/sync/repository-requests for one repository, with the same retries as the batches. The body has only
 * `repository` and, when `related` is a list, `related`. Returns what request() returns.
 */
export function requestRepository(pairing, credential, { repository, related = null }, http) {
  const body = { repository: String(repository) };
  if (Array.isArray(related)) body.related = related.map(String);
  return request(pairing.url, 'POST', REQUESTS_PATH, { ...http, credential, body: JSON.stringify(body) });
}

/** A 200 or 201 answer of the contract, reduced to `{ status, product, stays, suggestions }`; null for anything else. */
export function acceptedOf(res) {
  if (res?.status !== 200 && res?.status !== 201) return null;
  const b = res.body;
  if (!isObject(b) || !ACCEPTED.includes(b.status)) return null;
  const product = isObject(b.product) && clean(b.product.id) !== null && clean(b.product.name) !== null
    ? { id: clean(b.product.id), name: clean(b.product.name) }
    : null;
  const stays = (Array.isArray(b.stays) ? b.stays.slice(0, 100) : [])
    .filter(isObject)
    .map((s) => ({ owner: clean(s.owner, 39), name: clean(s.name, 100), product_name: clean(s.product_name) }))
    .filter((s) => s.owner !== null && s.name !== null && s.product_name !== null);
  const suggestions = Number.isSafeInteger(b.suggestions) && b.suggestions >= 0 ? b.suggestions : 0;
  return { status: b.status, product, stays, suggestions };
}

/** The `status` of a result and the stderr line for an answer that is not a 200 or 201 of the contract. */
function refusal(repo, res) {
  if (res.status === 409) return { status: 'not_now', line: `${repo}: the workspace cannot take this request now (409 conflict); run eminzo sync share again later` };
  if (res.status === 403) return { status: 'forbidden', line: `${repo}: your role in the workspace cannot ask for repositories (403 forbidden)` };
  if (res.status === 200 || res.status === 201) return { status: 'failed', line: `${repo}: the web answered ${res.status} with something that is not the contract; check sync.url` };
  if (res.error === 'redirect') return { status: 'failed', line: `${repo}: the web answered with a redirect, which eminzo does not follow; set sync.url to the final address and pair again` };
  if (res.status === 0) return { status: 'failed', line: `${repo}: the web could not be reached; run eminzo sync share again later` };
  if (res.status === 404) return { status: 'failed', line: `${repo}: the web answered 404 (not_found) to ${REQUESTS_PATH}: sync.url is not the address of the Eminzo web` };
  return { status: 'failed', line: `${repo}: the web answered ${res.status} (${errorCode(res)}) to ${REQUESTS_PATH}` };
}

/** Runs the subcommand. `repos` are valid `owner/name` in lower case, without duplicates. Returns the exit status. */
export async function share({
  repos, off = false, env = process.env, fetch = globalThis.fetch, sleep = realSleep, random = Math.random, now = Date.now, store,
  indexPath = defaultIndexPath(env), out = (text) => process.stdout.write(text), err = (text) => process.stderr.write(text),
}) {
  const say = (text) => err(`sync share: ${String(text).replace(/[\r\n]+/g, ' ')}\n`);
  const print = (value) => out(`${JSON.stringify(value, null, 2)}\n`);
  const all = readPairings(env).pairings;
  const active = all.filter((p) => !p.revoked);
  if (!active.length) {
    say(all.length
      ? 'every pairing of this computer was revoked; pair again with eminzo sync login. Nothing was asked'
      : 'this computer is not paired with any workspace; run eminzo sync login first. Nothing was asked');
    print({ paired: false, error: 'not_paired', workspace: null, results: [] });
    return 1;
  }
  if (active.length > 1) {
    say('this computer is paired with more than one workspace and share works with exactly one; nothing was asked');
    print({ paired: true, error: 'several_pairings', workspace: null, results: [] });
    return 1;
  }
  const [pairing] = active;
  const workspaceId = pairing.workspace_id;
  const workspace = { id: workspaceId, slug: pairing.workspace?.slug ?? null };
  const switchTo = off ? 'off' : 'on';
  const result = (repo, status, extra = {}) => ({
    repo, switch: switchTo, status, error: null, related: null, product: null, stays: [], suggestions: 0, ...extra,
  });
  const finish = (results, code) => { print({ paired: true, error: null, workspace, results }); return code; };

  if (!setSwitch(workspaceId, repos, switchTo, indexPath)) {
    say('the job index is not available, so the switch cannot be kept; nothing was asked');
    return finish(repos.map((repo) => result(repo, 'failed')), 1);
  }
  if (off) return finish(repos.map((repo) => result(repo, 'off')), 0);

  const found = credentialOf(store, pairing);
  if (!found.credential) {
    say(found.message.replace(/ The jobs stay pending$/, ''));
    return finish(repos.map((repo) => result(repo, 'skipped')), 1);
  }
  const { credential } = found;
  const http = { fetch, sleep, random, now };
  const results = [];
  let failed = false;
  let revoked = false;
  for (const repo of repos) {
    if (revoked) { results.push(result(repo, 'skipped')); continue; }
    const related = relatedAtBase(repo, indexPath);
    const res = await requestRepository(pairing, credential, { repository: repo, related }, http);
    const accepted = acceptedOf(res);
    if (accepted) {
      recordShared(workspaceId, repo, { state: accepted.status === 'pending' ? 'pending' : 'registered', related, at: new Date(now()).toISOString() }, indexPath);
      results.push(result(repo, accepted.status, { related, product: accepted.product, stays: accepted.stays, suggestions: accepted.suggestions }));
      continue;
    }
    failed = true;
    const error = res.status > 0 && res.status !== 200 && res.status !== 201 ? errorCode(res) : null;
    if (res.status === 401) {
      revoked = true;
      say(problem(pairing, res, REQUESTS_PATH, env, http).message.replace(/; nothing more goes to it/, '; nothing more is asked'));
      results.push(result(repo, 'revoked', { error, related }));
      continue;
    }
    const { status, line } = refusal(repo, res);
    say(line);
    results.push(result(repo, status, { error, related }));
  }
  return finish(results, failed ? 1 : 0);
}
