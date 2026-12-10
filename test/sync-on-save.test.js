// The sync of every job save (factory/lib/sync-on-save.js), in process: one bounded, silent attempt that sends one batch
// of what is pending to each active pairing, with the simulated web of test/helpers/fake-web.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { confirmedFor } from '../factory/lib/index-db.js';
import { secretStore } from '../factory/lib/secret-store.js';
import { markRevoked } from '../factory/lib/sync-local.js';
import { ON_SAVE_BUDGET_MS, syncOnSave, syncOnSaveEnabled } from '../factory/lib/sync-on-save.js';
import { WORKSPACE_ID, answer, credentialFor, fakeWeb, machine, memoryStore, pair } from './helpers/fake-web.js';

const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const ids = (req) => req.body.events.map((e) => e.event_id);
const batches = (web) => web.to('/v1/sync/batches');
const v1 = (web) => web.requests.filter((r) => r.path.startsWith('/v1/'));
const EVENT = (issue, updated, slug = 'acme/api') => `github.com/${slug}#${issue}@${updated}`;

/** A store that counts its reads. */
function countingStore(inner = memoryStore()) {
  const store = { ...inner, gets: 0, get(key) { store.gets++; return inner.get(key); } };
  return store;
}

/** Runs one attempt and keeps what it wrote to stderr. */
async function attempt(m, store, extra = {}) {
  let err = '';
  const result = await syncOnSave({ env: m.env, store, err: (t) => { err += t; }, ...extra });
  return { ...result, err };
}

test('the budget of one attempt is 3 s', () => {
  assert.equal(ON_SAVE_BUDGET_MS, 3000);
});

test('AC-5: syncOnSaveEnabled is false without sync.json, with off, with the index off and under the test runner without on', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    assert.equal(syncOnSaveEnabled({ ...m.env }), false, 'no ~/.eminzo/sync.json');
    await pair(m, web, memoryStore());
    assert.equal(syncOnSaveEnabled({ ...m.env }), true, 'paired, outside the test runner');
    assert.equal(syncOnSaveEnabled({ ...m.env, EMINZO_SYNC_ON_SAVE: 'off' }), false);
    assert.equal(syncOnSaveEnabled({ ...m.env, EMINZO_INDEX_PATH: 'off' }), false);
    assert.equal(syncOnSaveEnabled({ ...m.env, NODE_TEST_CONTEXT: 'child-v8' }), false);
    assert.equal(syncOnSaveEnabled({ ...m.env, NODE_TEST_CONTEXT: 'child-v8', EMINZO_SYNC_ON_SAVE: 'on' }), true);
    assert.equal(syncOnSaveEnabled(null), false, 'never throws');
  } finally { await web.close(); }
});

test('AC-5: with no pairing, every pairing revoked or a broken sync.json, an attempt asks nothing and says nothing', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const lonely = machine();
    lonely.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const store = countingStore();
    const none = await attempt(lonely, store);
    assert.deepEqual({ attempted: none.attempted, sent: none.sent, err: none.err }, { attempted: false, sent: 0, err: '' });

    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const inner = memoryStore();
    await pair(m, web, inner);
    const before = web.requests.length;
    markRevoked(m.env, web.url, WORKSPACE_ID);
    const counted = countingStore(inner);
    const revoked = await attempt(m, counted);
    assert.equal(revoked.attempted, false);
    assert.equal(revoked.err, '', 'never the "not paired" or "revoked" text of eminzo sync');
    assert.equal(web.requests.length, before, 'no request to the web');
    assert.equal(counted.gets, 0, 'the secure store is not asked');

    const broken = machine();
    mkdirSync(join(broken.home, '.eminzo'), { recursive: true });
    writeFileSync(join(broken.home, '.eminzo/sync.json'), '{ not json');
    const bad = await attempt(broken, countingStore());
    assert.equal(bad.err, '');
    assert.equal(bad.attempted, false);
  } finally { await web.close(); }
});

test('AC-5: a job of a repository the web does not return as registered is never sent, and nothing is said about it', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/other', { id: '009-other', issue: 9, updated: T(9) });
    const store = memoryStore();
    await pair(m, web, store);
    const only = await attempt(m, store);
    assert.equal(only.err, '');
    assert.equal(web.to('/v1/sync/repositories').length, 1, 'the registered list is read');
    assert.equal(batches(web).length, 0, 'nothing of acme/other is sent');

    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const mixed = await attempt(m, store);
    assert.equal(mixed.err, '');
    assert.equal(batches(web).length, 1);
    assert.deepEqual(ids(batches(web)[0]), [EVENT(1, T(1))]);
    assert.ok(!web.requests.some((r) => r.raw.includes('acme/other') || r.raw.includes('"other"')), 'acme/other never left');
  } finally { await web.close(); }
});

test('AC-6: a 401 marks the pairing revoked, says one line that asks for eminzo sync login, and the next attempt asks nothing', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const store = memoryStore();
    await pair(m, web, store);
    const credential = credentialFor(WORKSPACE_ID);
    web.state.credential = credentialFor(WORKSPACE_ID, 'X');
    const res = await attempt(m, store);
    assert.equal(res.attempted, true);
    assert.equal(res.err.split('\n').filter(Boolean).length, 1, res.err);
    assert.match(res.err, /^sync: .*eminzo sync login/);
    assert.ok(!res.err.includes(credential) && !res.err.includes(credential.split('.')[1]), 'never the credential');
    assert.equal(m.pairings().pairings[0].revoked, true);
    const before = web.requests.length;
    const counted = countingStore(store);
    const next = await attempt(m, counted);
    assert.equal(next.err, '');
    assert.equal(web.requests.length, before);
    assert.equal(counted.gets, 0);
  } finally { await web.close(); }
});

test('AC-3: a web that does not answer stops the attempt at the budget, with one GET, one line and the job still pending', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const store = memoryStore();
    await pair(m, web, store);
    web.on('GET /v1/sync/repositories', { hang: true });
    const start = Date.now();
    const res = await attempt(m, store, { budgetMs: 400 });
    const took = Date.now() - start;
    assert.ok(took < 1500, `took ${took} ms`);
    assert.equal(web.to('/v1/sync/repositories').length, 1, 'no retry');
    assert.equal(batches(web).length, 0);
    assert.equal(res.err.split('\n').filter(Boolean).length, 1, res.err);
    assert.match(res.err, /^sync: /);
    assert.equal(confirmedFor(WORKSPACE_ID, m.index).get('acme/api#1'), undefined, 'still pending');
  } finally { await web.close(); }
});

test('AC-3: a 429 with Retry-After or a 503 to the batch is tried once, without waiting, and the job stays pending', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const store = memoryStore();
    await pair(m, web, store);
    for (const [status, code] of [[429, 'rate_limited'], [503, 'unavailable']]) {
      web.on('POST /v1/sync/batches', answer(status, { error: code }, { 'retry-after': '120' }));
      const before = batches(web).length;
      const start = Date.now();
      const res = await attempt(m, store);
      assert.ok(Date.now() - start < 1500, 'no wait for Retry-After');
      assert.equal(batches(web).length, before + 1, `one POST for ${status}`);
      assert.equal(res.err.split('\n').filter(Boolean).length, 1, res.err);
      assert.match(res.err, new RegExp(`${status}`));
      assert.equal(confirmedFor(WORKSPACE_ID, m.index).get('acme/api#1'), undefined);
    }
  } finally { await web.close(); }
});

test('AC-3: a store whose child does not answer is given the time that is left as its timeout', () => {
  const seen = [];
  const store = secretStore({ platform: 'linux', which: () => '/usr/bin/secret-tool', timeoutMs: 1234, run: (cmd, args, opts) => { seen.push(opts.timeoutMs); return { status: 1, stdout: '', stderr: '' }; } });
  assert.equal(store.get('k'), null);
  assert.deepEqual(seen, [1234]);
  const plain = secretStore({ platform: 'linux', which: () => '/usr/bin/secret-tool', run: (cmd, args, opts) => { seen.push(opts.timeoutMs); return { status: 1, stdout: '', stderr: '' }; } });
  plain.get('k');
  assert.equal(seen[1], 30000, 'the default stays 30 s');
});

test('AC-4: two attempts in parallel over the same pending jobs end without error, each event once, the newest updated confirmed', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-first', issue: 1, updated: T(1) });
    m.add('acme/api', { id: '002-second', issue: 2, updated: T(2) });
    const store = memoryStore();
    await pair(m, web, store);
    m.add('acme/api', { id: '001-first', issue: 1, updated: T(7) });
    const [a, b] = await Promise.all([attempt(m, store), attempt(m, store)]);
    assert.equal(a.err, '');
    assert.equal(b.err, '');
    assert.deepEqual([...web.events.keys()].sort(), [EVENT(1, T(7)), EVENT(2, T(2))]);
    const sent = batches(web).flatMap(ids);
    assert.ok(sent.every((id) => web.events.has(id)));
    const confirmed = confirmedFor(WORKSPACE_ID, m.index);
    assert.equal(confirmed.get('acme/api#1'), T(7));
    assert.equal(confirmed.get('acme/api#2'), T(2));
  } finally { await web.close(); }
});

test('AC-7: during a backfill one attempt sends exactly one batch, newest first, without a pause, and the backfill goes on until a batch covers the rest', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    for (let i = 1; i <= 5; i++) m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    const store = memoryStore();
    await pair(m, web, store);
    assert.equal(m.pairings().pairings[0].backfill, true);

    const start = Date.now();
    const first = await attempt(m, store, { limits: { events: 3 } });
    assert.ok(Date.now() - start < 1500, 'no pause');
    assert.equal(first.err, '');
    assert.equal(batches(web).length, 1, 'exactly one POST');
    assert.equal(batches(web)[0].body.priority, 'backfill');
    assert.deepEqual(ids(batches(web)[0]), [EVENT(5, T(5)), EVENT(4, T(4)), EVENT(3, T(3))], 'the newest first');
    assert.equal(m.pairings().pairings[0].backfill, true, 'the backfill goes on');

    const second = await attempt(m, store, { limits: { events: 3 } });
    assert.equal(second.err, '');
    assert.equal(batches(web).length, 2);
    assert.equal(batches(web)[1].body.priority, 'backfill');
    assert.deepEqual(ids(batches(web)[1]), [EVENT(2, T(2)), EVENT(1, T(1))]);
    assert.equal(m.pairings().pairings[0].backfill, false, 'the batch covered the rest: backfill done');

    m.add('acme/api', { id: '006-job', issue: 6, updated: T(6) });
    await attempt(m, store, { limits: { events: 3 } });
    assert.equal(batches(web).length, 3);
    assert.equal(batches(web)[2].body.priority, 'live');
    assert.deepEqual(ids(batches(web)[2]), [EVENT(6, T(6))]);
  } finally { await web.close(); }
});
