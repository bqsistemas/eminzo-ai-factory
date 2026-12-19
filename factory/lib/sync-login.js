// `eminzo sync login [--json]`: pairs this computer with a workspace of the web through the device flow
// (POST /api/device/code, then POST /api/device/token until a person approves the code), keeps the credential in the
// system's secure store and the pairing (no secret) in ~/.eminzo/sync.json. It sends no job: the next `eminzo sync` does,
// as a backfill. The device_code and the credential are never printed; the user_code is, because a person approves it.
//
// --url <address>: pairs with that web and reads no sync.url at all (a missing or invalid one does not matter).
//
// --json: NDJSON on stdout, one line per event: first {"status":"pending",...} as soon as the code arrives, last
// {"status":"paired","workspace_id","instance_id"} or {"status":"error","error":"<code>"}. Exit 0 paired, 1 refused,
// failed or expired.
import { hostname as osHostname } from 'node:os';

import { clearConfirmed, indexPath } from './index-db.js';
import { errorCode, realSleep, request } from './sync-http.js';
import { baseUrl, credentialKey, syncUrl, upsertPairing } from './sync-local.js';
import { Refused, syncUrlProblem } from './util.js';

const CREDENTIAL = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GENERIC_NAME = 'computer';
const MAX_EXPIRES_S = 3600;
const MIN_INTERVAL_S = 1;
const MAX_INTERVAL_S = 60;

/** The computer's suggested name: trimmed, without control characters, at most 64 code points; a fixed name when empty. */
export function cleanHostname(value) {
  const text = String(value ?? '').replace(/\p{Cc}/gu, '').trim();
  const cut = [...text].slice(0, 64).join('').trim();
  return cut || GENERIC_NAME;
}

/** An http(s) verification URI of the web, with `?code=<user_code>` added; null when it is not one. */
function completeUri(uri, userCode) {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.searchParams.set('code', userCode);
    return url.href;
  } catch {
    return null;
  }
}

const MESSAGES = {
  invalid_device_code: 'the web refused the code (unknown, expired or already used); run eminzo sync login again',
  expired_token: 'the code expired before anyone approved it; run eminzo sync login again',
  invalid_credential: 'the web answered with a credential that does not have the expected shape; nothing was saved, run eminzo sync login again',
  invalid_response: 'the web answered with something that is not the device flow of Eminzo; check sync.url',
  store_failed: 'the secure store did not keep the credential; nothing was saved, run eminzo sync login again',
  redirect: 'the web answered with a redirect, which eminzo does not follow; set sync.url to the final address of the web',
  network: 'the web could not be reached; check the web address and the network, then run eminzo sync login again',
};

/**
 * Runs the login. `out`/`err` write text; `fetch`, `sleep`, `now`, `hostname` and `store` (secret-store.js) are
 * injectable. Returns the exit status; throws Refused (exit 1) before any request when sync.url is missing or wrong, or
 * when this computer has no secure store.
 */
export async function login({
  root = null, env = process.env, json = false, url: given = null, out, err, fetch = globalThis.fetch, sleep = realSleep, now = Date.now,
  random = Math.random, hostname = osHostname, store,
}) {
  const say = (event) => { if (json) out(`${JSON.stringify(event)}\n`); };
  const refuse = (code, message) => { say({ status: 'error', error: code }); return new Refused(message); };
  let url;
  if (given !== null) {
    const problem = syncUrlProblem(given);
    if (problem) throw refuse('invalid_address', `--url: ${problem}`);
    url = baseUrl(given);
  } else {
    try {
      ({ url } = syncUrl({ root, env }));
    } catch (e) {
      throw refuse('not_configured', e.message);
    }
  }
  if (!store?.available) {
    throw refuse('no_secure_store', `this computer has no secure store eminzo can use (${store?.missing ?? 'unknown'} was not found); `
      + 'the credential is never written to a file, so pairing is refused. Install it (macOS: security, Linux: secret-tool with a running secret service, Windows: PowerShell) and try again');
  }

  const fail = (code, detail) => {
    say({ status: 'error', error: code });
    err(`sync login: ${MESSAGES[code] ?? detail ?? `the web answered ${code}`}\n`);
    return 1;
  };
  const http = { fetch, sleep, random, now };

  const code = await request(url, 'POST', '/api/device/code', { ...http, body: { hostname: cleanHostname(hostname()) } });
  if (code.status !== 200) {
    if (code.status === 0) return fail(code.error);
    return fail(errorCode(code), `the web answered ${code.status} (${errorCode(code)}) to /api/device/code; check sync.url`);
  }
  const b = code.body ?? {};
  const userCode = typeof b.user_code === 'string' && /^[A-Za-z0-9-]{1,32}$/.test(b.user_code) ? b.user_code : null;
  const link = userCode ? completeUri(b.verification_uri, userCode) : null;
  const deviceCode = typeof b.device_code === 'string' && b.device_code.length > 0 && b.device_code.length <= 512 ? b.device_code : null;
  const expiresIn = Number.isInteger(b.expires_in) && b.expires_in > 0 ? Math.min(b.expires_in, MAX_EXPIRES_S) : null;
  // At least 1 s between polls, whatever the web says (an interval of 0 would poll without a pause until the code expires).
  const interval = Number.isInteger(b.interval) && b.interval >= 0 ? Math.min(Math.max(b.interval, MIN_INTERVAL_S), MAX_INTERVAL_S) : 5;
  if (!userCode || !link || !deviceCode || !expiresIn) return fail('invalid_response');

  if (json) {
    say({ status: 'pending', user_code: userCode, verification_uri: b.verification_uri, verification_uri_complete: link, expires_in: expiresIn, interval });
  } else {
    const minutes = Math.max(1, Math.round(expiresIn / 60));
    out(`To pair this computer with a workspace of ${url}:\n`
      + `  1. Open ${link}\n`
      + `  2. Check that the page shows the code ${userCode} and approve it.\n`
      + `Waiting for the approval (the code expires in ${minutes} minute${minutes === 1 ? '' : 's'}; Ctrl-C stops)...\n`);
  }

  const deadline = now() + expiresIn * 1000;
  let wait = interval * 1000;
  let answer = null;
  for (;;) {
    await sleep(wait);
    if (now() >= deadline) return fail('expired_token');
    wait = interval * 1000;
    const res = await request(url, 'POST', '/api/device/token', { ...http, retry: false, body: { device_code: deviceCode } });
    if (res.status === 200) { answer = res.body; break; }
    if (res.error === 'redirect') return fail('redirect');
    const errCode = errorCode(res);
    if (res.status === 0 || res.status >= 500 || errCode === 'authorization_pending') continue; // keep polling until it expires
    if (res.status === 429) { wait = res.retryAfter ?? interval * 2000; continue; }
    if (errCode === 'invalid_device_code') return fail('invalid_device_code');
    return fail(errCode, `the web answered ${res.status} (${errCode}) to /api/device/token`);
  }

  const workspaceId = answer?.workspace_id;
  const instanceId = answer?.instance_id;
  const credential = answer?.credential;
  if (typeof workspaceId !== 'string' || !UUID.test(workspaceId) || typeof instanceId !== 'string' || !/^[0-9A-Fa-f-]{36}$/.test(instanceId)
    || typeof credential !== 'string' || !CREDENTIAL.test(credential) || credential.split('.')[0] !== workspaceId) {
    return fail('invalid_credential');
  }
  const key = credentialKey({ url, workspace_id: workspaceId });
  try {
    store.put(key, credential);
  } catch {
    return fail('store_failed');
  }
  upsertPairing(env, { url, workspace_id: workspaceId, instance_id: instanceId, at: new Date(now()).toISOString() });
  clearConfirmed(workspaceId, indexPath(env));

  if (json) say({ status: 'paired', workspace_id: workspaceId, instance_id: instanceId });
  else out(`Paired with workspace ${workspaceId} (instance ${instanceId}). Run eminzo sync to send this computer's jobs.\n`);
  return 0;
}
