// A simulated Eminzo web for the `eminzo sync` tests: node:http on 127.0.0.1, port 0 (or a given port, to come back up
// after a "down" phase). It answers with the exact shapes of the contract (issue #116, author's comment): errors are
// `{ error }`, `authorization_pending` is a 400, a batch gets a 202 with `rejected`. Every request is recorded
// (method, path, headers, parsed body) and every route can be programmed with a queue of answers (the last one repeats)
// or a function (`{ destroy: true }` drops the connection, `{ hang: true }` never answers). Accepted events are kept by `event_id`, so a resend never duplicates (as the real ingest does).
import { createServer } from 'node:http';

export const WORKSPACE_ID = '0b6c8f8e-6d1a-4c55-9a0e-3f1f2a6b7c8d';
export const OTHER_WORKSPACE_ID = '7d2e1c3b-1111-4a2b-8c3d-9e8f7a6b5c4d';
export const INSTANCE_ID = 'c1a2b3c4-d5e6-4f70-8a9b-0c1d2e3f4a5b';
export const DEVICE_CODE = 'DEVICEcodeDEVICEcodeDEVICEcodeDEVICEcode123';
export const USER_CODE = 'WDJB-MJHT';

/** A credential of the contract's shape for `workspaceId`: `<workspace_id>.<43 base64url>`. */
export const credentialFor = (workspaceId, fill = 'S') => `${workspaceId}.${fill.repeat(43)}`;

const json = (status, body, headers = {}) => ({ status, body, headers });

/**
 * Starts the simulated web. `workspaceId` is the workspace this server pairs with and serves; `repositories` the
 * repositories it says are registered (`owner/name`), `pending` and `declined` the ones waiting for an owner or admin and
 * the ones declined (`owner/name`; `legacy: true` leaves both fields out of the GET, as an older web does). `role` is the
 * person's role for `POST /v1/sync/repository-requests`: `owner` registers at once, `member` leaves a pending request.
 * `slug` is the workspace's slug in the GET answer (two webs with different slugs are two workspaces a person tells apart).
 */
export async function fakeWeb({
  workspaceId = WORKSPACE_ID, repositories = [], pending = [], declined = [], role = 'owner', legacy = false, port = 0, rejected = [], credential, slug = 'acme',
} = {}) {
  const requests = [];
  const events = new Map();
  const queues = new Map();
  const state = {
    workspaceId, slug, credential: credential ?? credentialFor(workspaceId), rejected: new Set(rejected), repositories, pending, declined, role, legacy,
  };
  const listed = (list) => list.map((slug) => ({ host: 'github.com', owner: slug.split('/')[0], name: slug.split('/')[1] }));

  const defaults = {
    'POST /api/device/code': () => json(200, {
      device_code: DEVICE_CODE, user_code: USER_CODE, verification_uri: `${web.url}/share`, expires_in: 900, interval: 5,
    }),
    'POST /api/device/token': () => json(200, { credential: state.credential, instance_id: INSTANCE_ID, workspace_id: state.workspaceId }),
    'GET /v1/sync/repositories': (req) => (req.headers.authorization !== `Bearer ${state.credential}`
      ? json(401, { error: 'unauthorized' })
      : json(200, {
        workspace: { id: state.workspaceId, slug: state.slug, name: 'Acme', kind: 'organization' },
        user: { id: 'u-1', login: 'alex', first_name: 'Alex', last_name: 'Doe' },
        repositories: listed(state.repositories),
        ...(state.legacy ? {} : { pending: listed(state.pending), declined: listed(state.declined) }),
      })),
    // The rules of bqsistemas/eminzo-ai-dashboard#115: an owner registers (201), a member asks (201, or 200 when a request
    // already waits), a registered repository answers 200 already_registered and creates nothing.
    'POST /v1/sync/repository-requests': (req) => {
      if (req.headers.authorization !== `Bearer ${state.credential}`) return json(401, { error: 'unauthorized' });
      const repo = String(req.body?.repository ?? '').toLowerCase();
      const product = { id: '5f0c2a8e-1b2c-4d3e-8f9a-0b1c2d3e4f5a', name: 'App' };
      if (state.repositories.includes(repo)) return json(200, { status: 'already_registered', product, stays: [], suggestions: 0 });
      if (state.role === 'owner') {
        state.repositories = [...state.repositories, repo];
        state.pending = state.pending.filter((r) => r !== repo);
        state.declined = state.declined.filter((r) => r !== repo);
        return json(201, { status: 'registered', product, stays: [], suggestions: 0 });
      }
      if (state.pending.includes(repo)) return json(200, { status: 'pending', product: null, stays: [], suggestions: 0 });
      state.pending = [...state.pending, repo];
      return json(201, { status: 'pending', product: null, stays: [], suggestions: 0 });
    },
    'POST /v1/sync/batches': (req) => {
      if (req.headers.authorization !== `Bearer ${state.credential}`) return json(401, { error: 'unauthorized' });
      const rejectedOut = [];
      let accepted = 0;
      for (const event of req.body?.events ?? []) {
        if (state.rejected.has(event.event_id)) { rejectedOut.push({ event_id: event.event_id, reason: 'repository_not_registered' }); continue; }
        events.set(event.event_id, event);
        accepted++;
      }
      return json(202, { batch_id: req.body?.batch_id, accepted, rejected: rejectedOut });
    },
  };

  const answer = (req) => {
    const key = `${req.method} ${req.path}`;
    const queue = queues.get(key);
    let next = null;
    if (queue && queue.length) next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === 'function') next = next(req);
    if (next) return next;
    const fallback = defaults[key];
    return fallback ? fallback(req) : json(404, { error: 'not_found' });
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      const url = new URL(req.url, 'http://127.0.0.1');
      const record = { method: req.method, url: req.url, path: url.pathname, headers: { ...req.headers }, body, raw };
      requests.push(record);
      const out = answer(record);
      if (out.destroy) { req.socket.destroy(); return; }
      if (out.hang) return; // a web that never answers (closed with the server)
      res.writeHead(out.status, { 'content-type': 'application/json', ...out.headers });
      res.end(out.body === undefined ? '' : JSON.stringify(out.body));
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const web = {
    url: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    requests,
    events,
    state,
    /** Programs `METHOD /path` with answers (`{ status, body, headers }` or `(req) => answer`), used in order; the last one repeats. */
    on(route, ...answers) { queues.set(route, answers); return web; },
    reset(route) { queues.delete(route); return web; },
    to(path) { return requests.filter((r) => r.path === path); },
    close() {
      return new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
    },
  };
  return web;
}

export { json as answer };

// --- the machine side of the tests: an index with jobs, a temporary HOME, a store in memory, `sync` in process -----

import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { indexJob } from '../../factory/lib/index-db.js';
import { main as syncMain } from '../../factory/lib/sync.js';
import { tempDir } from './tmp.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const syncScript = join(repoRoot, 'factory/lib/sync.js');

export const JOB = {
  pr: null, stage: 'build', started: '2026-12-08T21:00:00.000Z', round: 1, max_rounds: 3, history: [], reviews: {}, decision: null,
  finished: null, cost_status: 'pending', cost_usd: null,
};

/**
 * A temporary machine: `home` (HOME), `index` (EMINZO_INDEX_PATH), `root` (a checkout with factory/config.json, the
 * FACTORY_ROOT of the runs) and `env`. `add(slug, job)` indexes a job of the GitHub repository `owner/name`.
 */
export function machine() {
  const dir = tempDir('sync-machine-');
  const home = join(dir, 'home');
  const root = join(dir, 'root');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ repo: 'https://github.com/acme/root', base: 'origin/main' }));
  const index = join(dir, 'index.sqlite');
  const env = { HOME: home, USERPROFILE: home, EMINZO_INDEX_PATH: index };
  const add = (slug, job) => {
    const checkout = join(dir, 'checkouts', slug.replace('/', '__'));
    mkdirSync(join(checkout, 'factory/jobs', job.id), { recursive: true });
    if (!indexJob({ root: checkout, config: { repo: `https://github.com/${slug}` } }, { ...JOB, ...job }, { path: index })) throw new Error('index write failed');
  };
  const pairings = () => {
    const file = join(home, '.eminzo/sync.json');
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  };
  const setUrl = (url, where = 'local') => {
    if (where === 'local') writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ sync: { url } }));
    else { mkdirSync(join(home, '.eminzo'), { recursive: true }); writeFileSync(join(home, '.eminzo/config.json'), JSON.stringify({ sync: { url } })); }
  };
  return { dir, home, root, index, env, add, pairings, setUrl };
}

/** A secure store in memory, with the same interface as secret-store.js. */
export function memoryStore() {
  const map = new Map();
  return {
    available: true, missing: null, map,
    put(key, secret) { map.set(key, secret); return true; },
    get(key) { return map.has(key) ? map.get(key) : null; },
    delete(key) { map.delete(key); return true; },
  };
}

/** A fake clock: `sleep` records each wait and moves `now` forward. */
export function clock(start = Date.parse('2026-12-09T10:00:00.000Z')) {
  let t = start;
  const sleeps = [];
  return { sleeps, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
}

/**
 * Runs `sync <args>` in this process with injected parts, capturing stdout and stderr. Returns `{ code, out, err }`, or
 * `{ code, refused, usage, out, err }` when it throws (what runCli would map to 1 or 2).
 */
export async function runSync(args, m, deps = {}) {
  let out = '';
  let err = '';
  const c = deps.clock ?? clock();
  const all = {
    root: m.root, out: (t) => { out += t; }, err: (t) => { err += t; }, sleep: c.sleep, now: c.now, random: () => 0.5,
    hostname: () => 'alex-laptop', pauseMs: 0, ...deps,
  };
  try {
    const code = await syncMain(args, { env: m.env, deps: all });
    return { code, out, err };
  } catch (e) {
    return { code: e?.constructor?.name === 'Usage' ? 2 : 1, thrown: e, message: String(e?.message), out, err };
  }
}

/** Pairs the machine with `web` in process (sync.url set to it), approving at once. */
export async function pair(m, web, store) {
  m.setUrl(web.url);
  const res = await runSync(['login', '--json'], m, { store });
  if (res.code !== 0) throw new Error(`pairing failed: ${res.err} ${res.message ?? ''}`);
  return res;
}

/**
 * A fake `security` and `secret-tool` (one node script under both names) in a folder for PATH: it keeps the secrets in a
 * JSON file of the test and logs every argv. It is the test's stand-in, not a fallback of the product.
 */
export function fakeStoreCommands(dir) {
  const bindir = join(dir, 'fake-bin');
  mkdirSync(bindir, { recursive: true });
  const file = join(dir, 'fake-store.json');
  const log = join(dir, 'fake-store-argv.log');
  const script = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const file = ${JSON.stringify(file)};
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([path.basename(process.argv[1]), ...args]) + '\\n');
const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = () => fs.writeFileSync(file, JSON.stringify(data));
const stdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const name = path.basename(process.argv[1]);
if (name === 'security') {
  if (args[0] === '-i') {
    const line = stdin();
    const account = /-a "([^"]*)"/.exec(line)?.[1];
    const secret = /-w "([^"]*)"/.exec(line)?.[1];
    if (!account || !secret) process.exit(1);
    data[account] = secret; save(); process.exit(0);
  }
  if (args[0] === 'find-generic-password') {
    const account = args[args.indexOf('-a') + 1];
    if (!(account in data)) process.exit(44);
    process.stdout.write(data[account] + '\\n'); process.exit(0);
  }
  if (args[0] === 'delete-generic-password') {
    const account = args[args.indexOf('-a') + 1];
    if (!(account in data)) process.exit(44);
    delete data[account]; save(); process.exit(0);
  }
  process.exit(1);
}
const account = args[args.indexOf('account') + 1];
if (args[0] === 'store') { data[account] = stdin(); save(); process.exit(0); }
if (args[0] === 'clear') { delete data[account]; save(); process.exit(0); }
if (args[0] === 'lookup') { if (!(account in data)) process.exit(1); process.stdout.write(data[account]); process.exit(0); }
process.exit(1);
`;
  for (const name of ['security', 'secret-tool']) {
    writeFileSync(join(bindir, name), script);
    chmodSync(join(bindir, name), 0o755);
  }
  return { bindir, file, log, read: () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) };
}

/** Runs the real `sync` script in a child process with the machine's env and `extra` (PATH included). */
export function syncCli(args, m, extra = {}) {
  return spawnSync(process.execPath, [syncScript, ...args], {
    encoding: 'utf8', cwd: m.root,
    env: { PATH: process.env.PATH, ...m.env, FACTORY_ROOT: m.root, ...extra },
  });
}

/** Like syncCli but asynchronous, so a fake web in this process can answer while the child runs. */
export function syncCliAsync(args, m, extra = {}) {
  return new Promise((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      const child = spawn(process.execPath, [syncScript, ...args], {
        cwd: m.root, env: { PATH: process.env.PATH, ...m.env, FACTORY_ROOT: m.root, ...extra },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  });
}
