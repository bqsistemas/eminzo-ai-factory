// The HTTP client of `eminzo sync`, over the global fetch: JSON in and out, a timeout per request, no redirects (a 3xx
// is a configuration error, and the credential is never forwarded to another host), and retries with exponential
// backoff and "full jitter" for 429, 500, 503 and network errors. The credential goes only in `Authorization: Bearer`;
// it never enters a URL, a body this module builds, or a message.
export const ATTEMPTS = 5;
export const TIMEOUT_MS = 30000;
const MAX_BACKOFF_MS = 60000;
const MAX_RETRY_AFTER_MS = 300000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const RETRIABLE = new Set([429, 500, 503]);

export const realSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The wait before attempt `attempt + 1` (attempt counts from 1): random(0, min(60 s, 1 s × 2^(attempt−1))). */
export const backoff = (attempt, random = Math.random) => Math.floor(random() * Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempt - 1)));

/** A Retry-After header (seconds or an HTTP date) in ms, at most 300 s; null when absent or unreadable. */
export function retryAfterMs(value, now = Date.now) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  let ms = null;
  if (/^\d+$/.test(text)) ms = Number(text) * 1000;
  else {
    const at = Date.parse(text);
    if (Number.isFinite(at)) ms = Math.max(0, at - now());
  }
  return ms === null ? null : Math.min(MAX_RETRY_AFTER_MS, ms);
}

/** The response body, read up to MAX_BODY_BYTES, as JSON (null when it is not JSON or is too big). */
async function readBody(res) {
  try {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
      }
      const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
      return text ? JSON.parse(text) : null;
    }
    const text = await res.text();
    return text && text.length <= MAX_BODY_BYTES ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** True when a fetch failure is a redirect refused by `redirect: 'error'` (a configuration error, never retried). */
const isRedirect = (err) => /redirect/i.test(String(err?.cause?.message ?? '')) || /redirect/i.test(String(err?.message ?? ''));

/**
 * One request to the web: `base` (a sync.url, no trailing slash) + `path`. Returns `{ status, body, retryAfter, error }`:
 * `status` 0 with `error` `network` (no answer after the attempts) or `redirect` (a 3xx). `body` is the parsed JSON or
 * null. With `retry` (the default) a 429, 500, 503 or network error is tried again, up to `attempts`, waiting the backoff
 * or the 429's Retry-After; the same `body` is sent each time. With `retry: false` there is one attempt and it never
 * sleeps (no backoff, no Retry-After), so `timeoutMs` bounds the whole call. `fetch`, `sleep`, `random`, `now` are for tests.
 */
export async function request(base, method, path, {
  body, credential, fetch = globalThis.fetch, sleep = realSleep, random = Math.random, now = Date.now, retry = true,
  attempts = ATTEMPTS, timeoutMs = TIMEOUT_MS,
} = {}) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (credential) headers.Authorization = `Bearer ${credential}`;
  const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
  const tries = retry ? Math.max(1, attempts) : 1;
  let last = { status: 0, body: null, retryAfter: null, error: 'network' };
  for (let attempt = 1; attempt <= tries; attempt++) {
    let wait = null;
    try {
      const res = await fetch(`${base}${path}`, {
        method, headers, body: payload, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) return { status: 0, body: null, retryAfter: null, error: 'redirect' };
      const retryAfter = retryAfterMs(res.headers?.get?.('retry-after'), now);
      last = { status: res.status, body: await readBody(res), retryAfter, error: null };
      if (!RETRIABLE.has(res.status)) return last;
      if (res.status === 429) wait = retryAfter;
    } catch (err) {
      if (isRedirect(err)) return { status: 0, body: null, retryAfter: null, error: 'redirect' };
      last = { status: 0, body: null, retryAfter: null, error: 'network' };
    }
    if (attempt < tries) await sleep(wait ?? backoff(attempt, random));
  }
  return last;
}

/** The `error` code of a web answer (`{ "error": "<code>" }`) when it is a plain code, else `http_<status>`. */
export function errorCode(res) {
  const code = res?.body?.error;
  if (typeof code === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(code)) return code;
  return res?.error ?? `http_${res?.status ?? 0}`;
}
