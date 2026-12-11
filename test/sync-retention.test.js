// What the workspace decides about each repository (registered, pending, declined) and the local switch: the work of a
// repository that waits, was declined or is switched off stays on this computer. Simulated web, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { confirmedFor, requireSqlite } from '../factory/lib/index-db.js';
import { syncOnSave } from '../factory/lib/sync-on-save.js';
import {
  WORKSPACE_ID, answer, fakeWeb, machine, memoryStore, pair, runSync, syncCliAsync,
} from './helpers/fake-web.js';

const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const batches = (web) => web.to('/v1/sync/batches');
const sentIds = (web) => batches(web).flatMap((b) => b.body.events.map((e) => e.event_id));
const ofRepo = (slug) => (id) => id.startsWith(`github.com/${slug}#`);
const STATUS_FIELDS = ['url', 'workspace', 'person', 'instance_id', 'revoked', 'reachable', 'pending', 'backfill'];

async function status(m, store) {
  const res = await runSync(['status'], m, { store });
  assert.equal(res.code, 0, res.err);
  return JSON.parse(res.out);
}
const repoIn = (s, slug) => s.workspaces[0].repositories.find((r) => r.repo === slug);

async function hook(m, store) {
  let err = '';
  const result = await syncOnSave({ env: m.env, store, err: (t) => { err += t; } });
  return { ...result, err };
}

/** Every file under a folder (relative paths), sorted. */
const filesUnder = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();

/** The job rows of the index (id, data), read-only. */
function jobRows(index) {
  const db = new (requireSqlite().DatabaseSync)(index, { readOnly: true });
  try { return db.prepare('SELECT id, updated_at, data FROM job ORDER BY id').all().map((r) => ({ ...r })); } finally { db.close(); }
}

test('AC-3: a repository the web lists as pending sends nothing (sync and save hook) and status counts what waits', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'], pending: ['acme/app'] });
  try {
    const m = machine();
    m.add('acme/app', { id: '001-app', issue: 1, updated: T(1) });
    m.add('acme/app', { id: '002-app', issue: 2, updated: T(2) });
    m.add('acme/api', { id: '003-api', issue: 3, updated: T(3) });
    const store = memoryStore();
    await pair(m, web, store);

    const res = await runSync([], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(sentIds(web), [`github.com/acme/api#3@${T(3)}`]);
    m.add('acme/app', { id: '004-app', issue: 4, updated: T(4) });
    const saved = await hook(m, store);
    assert.equal(saved.err, '');
    assert.equal(sentIds(web).filter(ofRepo('acme/app')).length, 0, 'nothing of acme/app left');
    assert.deepEqual([...confirmedFor(WORKSPACE_ID, m.index).keys()], ['acme/api#3']);

    const s = await status(m, store);
    const w = s.workspaces[0];
    assert.equal(s.paired, true);
    for (const field of STATUS_FIELDS) assert.ok(Object.hasOwn(w, field), field);
    assert.equal(w.pending, 0);
    assert.deepEqual(repoIn(s, 'acme/app'), { repo: 'acme/app', state: 'pending', switch: null, waiting: 3 });
    assert.deepEqual(repoIn(s, 'acme/api'), { repo: 'acme/api', state: 'registered', switch: null, waiting: 0 });
    assert.equal(w.waiting, 3);

    // The web cannot be reached: the states kept in the index are used.
    web.on('GET /v1/sync/repositories', answer(503, { error: 'unavailable' }));
    const offline = await status(m, store);
    assert.equal(offline.workspaces[0].reachable, false);
    assert.equal(repoIn(offline, 'acme/app').state, 'pending');
    assert.equal(repoIn(offline, 'acme/app').waiting, 3);
    assert.equal(offline.workspaces[0].waiting, 3);
  } finally { await web.close(); }
});

test('AC-4: when a pending repository is registered, every job (past ones too) goes once with the --dry-run event; again sends nothing', async () => {
  const web = await fakeWeb({ repositories: [], pending: ['acme/app'] });
  try {
    const m = machine();
    m.add('acme/app', { id: '001-app', issue: 1, updated: T(1) });
    m.add('acme/app', { id: '001-app-again', issue: 1, updated: T(5) });
    m.add('acme/app', { id: '002-app', issue: 2, updated: T(2) });
    const store = memoryStore();
    await pair(m, web, store);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(batches(web).length, 0);
    m.add('acme/app', { id: '003-app', issue: 3, updated: T(9) });

    const dry = await syncCliAsync(['--dry-run'], m);
    assert.equal(dry.status, 0, dry.stderr);
    const shown = new Map(JSON.parse(dry.stdout).map((e) => [e.event_id, e]));

    web.state.pending = [];
    web.state.repositories = ['acme/app'];
    const first = await runSync([], m, { store });
    assert.equal(first.code, 0, first.err);
    const sent = batches(web).flatMap((b) => b.body.events);
    assert.deepEqual(sent.map((e) => e.event_id).sort(), [`github.com/acme/app#1@${T(5)}`, `github.com/acme/app#2@${T(2)}`, `github.com/acme/app#3@${T(9)}`].sort());
    for (const event of sent) assert.deepEqual(event, shown.get(event.event_id), 'the same content as --dry-run');

    const second = await runSync([], m, { store });
    assert.equal(second.code, 0, second.err);
    assert.equal(batches(web).length, 1, 'the second run sends nothing');
    assert.equal(web.events.size, 3, 'one event per job in the web');
  } finally { await web.close(); }
});

test('AC-5: a declined repository sends nothing and touches nothing local; once registered, the next sync sends all of it', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'], declined: ['acme/app'] });
  try {
    const m = machine();
    m.add('acme/app', { id: '001-app', issue: 1, updated: T(1) });
    m.add('acme/app', { id: '002-app', issue: 2, updated: T(2) });
    m.add('acme/api', { id: '003-api', issue: 3, updated: T(3) });
    const store = memoryStore();
    await pair(m, web, store);
    const folder = join(m.dir, 'checkouts', 'acme__app', 'factory/jobs');
    const before = { files: filesUnder(folder), rows: jobRows(m.index) };

    assert.equal((await runSync([], m, { store })).code, 0);
    const confirmed = [...confirmedFor(WORKSPACE_ID, m.index)];
    assert.equal(sentIds(web).filter(ofRepo('acme/app')).length, 0);
    const s = await status(m, store);
    assert.deepEqual(repoIn(s, 'acme/app'), { repo: 'acme/app', state: 'declined', switch: null, waiting: 0 });
    assert.equal(s.workspaces[0].waiting, 0);
    assert.equal((await hook(m, store)).sent, 0);

    assert.deepEqual(filesUnder(folder), before.files, 'factory/jobs untouched');
    assert.deepEqual(jobRows(m.index), before.rows, 'the job rows untouched');
    assert.deepEqual([...confirmedFor(WORKSPACE_ID, m.index)], confirmed, 'sync_confirmed untouched');

    web.state.declined = [];
    web.state.repositories = ['acme/api', 'acme/app'];
    const later = await runSync([], m, { store });
    assert.equal(later.code, 0, later.err);
    assert.deepEqual(sentIds(web).filter(ofRepo('acme/app')).sort(), [`github.com/acme/app#1@${T(1)}`, `github.com/acme/app#2@${T(2)}`]);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(sentIds(web).filter(ofRepo('acme/app')).length, 2, 'once each');
  } finally { await web.close(); }
});

test('AC-6: switched off, nothing of the repository goes and nothing sent is touched; switched on, its pending jobs go', async () => {
  const web = await fakeWeb({ repositories: ['acme/app'], role: 'member' });
  try {
    const m = machine();
    m.add('acme/app', { id: '001-app', issue: 1, updated: T(1) });
    m.add('acme/app', { id: '002-app', issue: 2, updated: T(2) });
    const store = memoryStore();
    await pair(m, web, store);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(sentIds(web).length, 2);
    const confirmed = [...confirmedFor(WORKSPACE_ID, m.index)];
    const events = [...web.events];

    const count = web.requests.length;
    const off = await runSync(['share', '--off', 'acme/app'], m, { store });
    assert.equal(off.code, 0, off.err);
    assert.equal(web.requests.length, count, '--off asks nothing');
    assert.deepEqual(JSON.parse(off.out).results, [{
      repo: 'acme/app', switch: 'off', status: 'off', error: null, related: null, product: null, stays: [], suggestions: 0,
    }]);

    m.add('acme/app', { id: '002-app', issue: 2, updated: T(8) });
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal((await hook(m, store)).sent, 0);
    assert.equal(sentIds(web).length, 2, 'nothing of the switched-off repository');
    assert.deepEqual([...confirmedFor(WORKSPACE_ID, m.index)], confirmed);
    assert.deepEqual([...web.events], events);
    const s = await status(m, store);
    assert.deepEqual(repoIn(s, 'acme/app'), { repo: 'acme/app', state: 'registered', switch: 'off', waiting: 0 });
    assert.equal(s.workspaces[0].pending, 0, 'a switched-off repository is not pending');

    const on = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(on.code, 0, on.err);
    assert.equal(JSON.parse(on.out).results[0].status, 'already_registered');
    assert.equal((await status(m, store)).workspaces[0].pending, 1);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.deepEqual(sentIds(web).slice(2), [`github.com/acme/app#2@${T(8)}`]);

    // Switching on a repository the workspace does not count asks for it.
    m.add('acme/new', { id: '005-new', issue: 5, updated: T(5) });
    assert.equal((await runSync(['share', '--off', 'acme/new'], m, { store })).code, 0);
    const ask = await runSync(['share', 'acme/new'], m, { store });
    assert.equal(ask.code, 0, ask.err);
    assert.equal(JSON.parse(ask.out).results[0].status, 'pending');
    assert.equal(web.to('/v1/sync/repository-requests').at(-1).body.repository, 'acme/new');
    assert.equal(repoIn(await status(m, store), 'acme/new').state, 'pending');
  } finally { await web.close(); }
});

test('AC-8: an older web without pending or declined sends as today; a malformed pending list is outside the contract', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'], legacy: true });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-api', issue: 1, updated: T(1) });
    m.add('acme/other', { id: '002-other', issue: 2, updated: T(2) });
    const store = memoryStore();
    await pair(m, web, store);
    const res = await runSync([], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(sentIds(web), [`github.com/acme/api#1@${T(1)}`]);
    const s = await status(m, store);
    assert.equal(repoIn(s, 'acme/api').state, 'registered');
    assert.equal(repoIn(s, 'acme/other').state, 'none');
    assert.equal(s.workspaces[0].waiting, 0);

    m.add('acme/api', { id: '003-api', issue: 3, updated: T(3) });
    const body = {
      workspace: { id: WORKSPACE_ID, slug: 'acme', name: 'Acme', kind: 'organization' },
      user: { id: 'u-1', login: 'alex', first_name: 'Alex', last_name: 'Doe' },
      repositories: [{ host: 'github.com', owner: 'acme', name: 'api' }],
    };
    for (const pending of [[{ host: 'github.com', owner: 'acme' }], ['acme/app'], { owner: 'acme', name: 'app' }, null]) {
      web.on('GET /v1/sync/repositories', answer(200, { ...body, pending }));
      const bad = await runSync([], m, { store });
      assert.equal(bad.code, 1, JSON.stringify(pending));
      assert.match(bad.err, /not the contract/);
      assert.equal(batches(web).length, 1, 'nothing more was sent');
    }
    web.on('GET /v1/sync/repositories', answer(200, { ...body, declined: [{ host: 'github.com', owner: 1, name: 'x' }] }));
    assert.equal((await runSync([], m, { store })).code, 1);
    assert.equal(batches(web).length, 1);
  } finally { await web.close(); }
});
