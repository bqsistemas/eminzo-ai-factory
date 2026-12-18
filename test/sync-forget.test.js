// `eminzo sync login --url <address>` and `eminzo sync forget <address>`: pair with the web the caller names, and remove a
// pairing (and its credential and the job marks) without the network. Simulated webs, no real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { claimDestination, confirmedFor, destinationsFor } from '../factory/lib/index-db.js';
import { credentialKey, markRevoked, upsertPairing, writePairings, readPairings } from '../factory/lib/sync-local.js';
import {
  OTHER_WORKSPACE_ID, WORKSPACE_ID, fakeWeb, machine, memoryStore, pair, runSync,
} from './helpers/fake-web.js';

const W1 = OTHER_WORKSPACE_ID;
const W2 = WORKSPACE_ID;
const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const marks = (m) => Object.fromEntries(destinationsFor(m.index) ?? []);
const syncFile = (m) => join(m.home, '.eminzo/sync.json');
const sentTo = (web) => web.to('/v1/sync/batches').flatMap((b) => b.body.events.map((e) => e.event_id));

async function setup() {
  const w1 = await fakeWeb({ workspaceId: W1, repositories: ['acme/api'], slug: 'old' });
  const w2 = await fakeWeb({ workspaceId: W2, repositories: ['acme/api'], slug: 'new' });
  const m = machine();
  const store = memoryStore();
  return { w1, w2, m, store, close: async () => { await w1.close(); await w2.close(); } };
}

test('login --url pairs with the given web even when the config names another one, none, or an invalid one', async () => {
  const t = await setup();
  try {
    t.m.setUrl('ftp://not-a-valid-address');
    const res = await runSync(['login', '--json', '--url', `${t.w2.url}/`], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err + (res.message ?? ''));
    const lines = res.out.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.at(-1).status, 'paired');
    assert.ok(t.w2.requests.length > 0 && t.w1.requests.length === 0);
    assert.deepEqual(t.m.pairings().active, { url: t.w2.url, workspace_id: W2 });
    assert.ok(t.store.map.has(credentialKey({ url: t.w2.url, workspace_id: W2 })));

    const bare = machine();
    const ok = await runSync(['login', '--url', t.w1.url], bare, { store: memoryStore() });
    assert.equal(ok.code, 0, ok.err + (ok.message ?? ''));
    assert.equal(bare.pairings().pairings[0].url, t.w1.url, 'no sync.url anywhere');
  } finally { await t.close(); }
});

test('login --url refuses an invalid address (exit 1, names the problem) and a missing value is a usage error', async () => {
  const m = machine();
  const store = memoryStore();
  const res = await runSync(['login', '--json', '--url', 'http://example.com'], m, { store });
  assert.equal(res.code, 1);
  assert.match(res.message, /https/);
  assert.equal(JSON.parse(res.out.trim().split('\n').at(-1)).status, 'error');
  assert.equal(existsSync(syncFile(m)), false);
  for (const args of [['login', '--url'], ['login', '--url', '--json'], ['login', '--url', 'a', '--url', 'b'], ['login', '--url=https://x.dev']]) {
    assert.equal((await runSync(args, m, { store })).code, 2, args.join(' '));
  }
});

test('forget removes only the pairings of that address, deletes their credentials, clears active, releases only orphaned workspaces', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    assert.deepEqual(Object.values(marks(t.m)), [W1, W1]);
    await pair(t.m, t.w2, t.store); // W2 is now active
    assert.equal(confirmedFor(W1, t.m.index).size, 2);
    const key1 = credentialKey({ url: t.w1.url, workspace_id: W1 });
    const key2 = credentialKey({ url: t.w2.url, workspace_id: W2 });

    // Not the active one: active stays.
    const unknown = await runSync(['forget', 'https://nobody.example.com', '--json'], t.m, { store: t.store });
    assert.equal(unknown.code, 1);
    assert.deepEqual(JSON.parse(unknown.out), { removed: [], released: null, credentials_kept: false, error: 'not_paired' });
    const before = readFileSync(syncFile(t.m), 'utf8');

    const res = await runSync(['forget', `${t.w1.url}/`, '--json'], t.m, { store: t.store, fetch: async () => assert.fail('no network') });
    assert.equal(res.code, 0, res.err);
    const body = JSON.parse(res.out);
    assert.equal(body.removed[0].slug, 'old', 'the slug the web gave (read by the first sync)');
    assert.deepEqual(body, { removed: [{ url: t.w1.url, workspace_id: W1, slug: body.removed[0].slug }], released: 2, credentials_kept: false, error: null });
    assert.notEqual(readFileSync(syncFile(t.m), 'utf8'), before);
    const kept = t.m.pairings();
    assert.deepEqual(kept.pairings.map((p) => p.workspace_id), [W2]);
    assert.deepEqual(kept.active, { url: t.w2.url, workspace_id: W2 }, 'the other active pairing stays');
    assert.equal(t.store.map.has(key1), false, 'credential deleted');
    assert.equal(t.store.map.has(key2), true, 'the other credential stays');
    assert.deepEqual(marks(t.m), {}, 'marks released');
    assert.equal(confirmedFor(W1, t.m.index).size, 0);
  } finally { await t.close(); }
});

test('forgetting the active pairing clears active; a workspace that another pairing still has keeps its marks', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    // The same workspace id on a second address (a web moved): forgetting one address keeps the marks of the workspace.
    const twin = await fakeWeb({ workspaceId: W1, repositories: ['acme/api'], slug: 'old' });
    try {
      await pair(t.m, twin, t.store);
      const res = await runSync(['forget', twin.url, '--json'], t.m, { store: t.store });
      assert.equal(res.code, 0, res.err);
      assert.equal(JSON.parse(res.out).released, 0, 'W1 is still paired at the other address');
      assert.deepEqual(Object.values(marks(t.m)), [W1]);
      assert.equal(t.m.pairings().active, undefined, 'active went away with its pairing');
    } finally { await twin.close(); }
  } finally { await t.close(); }
});

test('after forget, a sync that failed because of a dead web exits 0 and the released jobs go to the active live web', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    assert.equal(sentTo(t.w1).length, 1);
    await pair(t.m, t.w2, t.store);
    const deadUrl = t.w1.url;
    await t.w1.close();
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(5) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 1, 'the dead pairing fails the run');
    assert.deepEqual(sentTo(t.w2), [], 'the marked job never goes to W2 while marked');

    const forget = await runSync(['forget', deadUrl], t.m, { store: t.store });
    assert.equal(forget.code, 0, forget.err);
    assert.match(forget.out, /^sync forget: removed /);
    assert.ok(forget.out.includes(deadUrl) && /1 job released/.test(forget.out), forget.out);

    const after = await runSync([], t.m, { store: t.store });
    assert.equal(after.code, 0, after.err);
    assert.equal(sentTo(t.w2).length, 1, 'the released job went to the active workspace');
    assert.deepEqual(Object.values(marks(t.m)), [W2]);
  } finally { await t.close(); }
});

test('forget errors: not_paired and invalid_address leave sync.json alone; a bad usage is exit 2', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    const before = readFileSync(syncFile(t.m), 'utf8');
    const bad = await runSync(['forget', 'http://example.com', '--json'], t.m, { store: t.store });
    assert.equal(bad.code, 1);
    assert.deepEqual(JSON.parse(bad.out), { removed: [], released: null, credentials_kept: false, error: 'invalid_address' });
    const none = await runSync(['forget', 'https://other.example.com'], t.m, { store: t.store });
    assert.equal(none.code, 1);
    assert.match(none.err, /not paired/);
    assert.equal(readFileSync(syncFile(t.m), 'utf8'), before);
    for (const args of [['forget'], ['forget', 'a', 'b'], ['forget', '--json'], ['forget', '--nope', t.w1.url]]) {
      assert.equal((await runSync(args, t.m, { store: t.store })).code, 2, args.join(' '));
    }
  } finally { await t.close(); }
});

test('forget removes a revoked pairing too, and a store that fails still removes the pairing (credentials_kept) ', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    markRevoked(t.m.env, t.w1.url, W1);
    assert.equal(t.m.pairings().pairings[0].revoked, true, 'the pairing is revoked before it is forgotten');
    const broken = { ...t.store, delete() { throw new Error('locked'); } };
    const res = await runSync(['forget', t.w1.url, '--json'], t.m, { store: broken });
    assert.equal(res.code, 0, res.err);
    const body = JSON.parse(res.out);
    assert.equal(body.credentials_kept, true);
    assert.deepEqual(t.m.pairings().pairings, []);
    assert.equal(t.store.map.size, 1, 'the credential is still in the store');

    // No store at all.
    await pair(t.m, t.w2, t.store);
    const none = { available: false, missing: 'secret-tool' };
    const res2 = await runSync(['forget', t.w2.url, '--json'], t.m, { store: none });
    assert.equal(res2.code, 0);
    assert.equal(JSON.parse(res2.out).credentials_kept, true);
  } finally { await t.close(); }
});

test('forget with the index unavailable still removes the pairings and reports released: null', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    const bad = join(t.m.dir, 'not-a-db');
    mkdirSync(bad);
    const m = { ...t.m, env: { ...t.m.env, EMINZO_INDEX_PATH: bad } };
    const res = await runSync(['forget', t.w1.url, '--json'], m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    const body = JSON.parse(res.out);
    assert.equal(body.released, null);
    assert.equal(body.removed.length, 1);
    assert.deepEqual(t.m.pairings().pairings, []);
    assert.match((await runSync(['forget', 'https://x.example.com'], m, { store: t.store })).err, /not paired/);
  } finally { await t.close(); }
});

test('forget matches the address after normalization (case, default port, trailing slash) and removes every pairing at one url', async () => {
  const m = machine();
  const store = memoryStore();
  const WA = '11111111-1111-4111-8111-111111111111';
  const WB = '22222222-2222-4222-8222-222222222222';
  const WC = '33333333-3333-4333-8333-333333333333';
  for (const [url, ws] of [['https://host.example.com', WA], ['https://host.example.com', WB], ['https://other.example.com', WC]]) {
    upsertPairing(m.env, { url, workspace_id: ws, instance_id: 'c1a2b3c4-d5e6-4f70-8a9b-0c1d2e3f4a5b' });
    store.put(credentialKey({ url, workspace_id: ws }), `${ws}.${'S'.repeat(43)}`);
  }
  const res = await runSync(['forget', 'HTTPS://Host.Example.com:443/', '--json'], m, { store });
  assert.equal(res.code, 0, res.err + (res.message ?? ''));
  const body = JSON.parse(res.out);
  assert.deepEqual(body.removed.map((r) => r.workspace_id).sort(), [WA, WB]);
  assert.deepEqual(m.pairings().pairings.map((p) => p.workspace_id), [WC]);
  assert.deepEqual([...store.map.keys()], [credentialKey({ url: 'https://other.example.com', workspace_id: WC })]);
});

test('forget with a broken sync.json prints a JSON error and exits 1', async () => {
  const m = machine();
  mkdirSync(join(m.home, '.eminzo'), { recursive: true });
  writeFileSync(syncFile(m), '{ not json');
  const res = await runSync(['forget', 'https://host.example.com', '--json'], m, { store: memoryStore() });
  assert.equal(res.code, 1);
  assert.deepEqual(JSON.parse(res.out), { removed: [], released: null, credentials_kept: false, error: 'invalid_pairing_file' });
  assert.equal(readFileSync(syncFile(m), 'utf8'), '{ not json');
});

test('a mark whose workspace no pairing has is an orphan: the job goes to the active workspace and the mark is replaced', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w2, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const GHOST = '99999999-9999-4999-8999-999999999999';
    claimDestination(GHOST, ['acme/api#1'], T(0), t.m.index);
    assert.deepEqual(Object.values(marks(t.m)), [GHOST]);
    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    assert.equal(sentTo(t.w2).length, 1, 'the orphaned job went to the active workspace');
    assert.deepEqual(Object.values(marks(t.m)), [W2]);
  } finally { await t.close(); }
});

test('the marks of a revoked pairing still hold: its jobs do not move to the active workspace', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    await pair(t.m, t.w2, t.store);
    markRevoked(t.m.env, t.w1.url, W1);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(5) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    assert.deepEqual(sentTo(t.w2), []);
    assert.deepEqual(Object.values(marks(t.m)), [W1]);
  } finally { await t.close(); }
});

test('a forget that died after writing sync.json (marks not released) recovers on the next sync', async () => {
  const t = await setup();
  try {
    await pair(t.m, t.w1, t.store);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    await pair(t.m, t.w2, t.store);
    const data = readPairings(t.m.env);
    data.pairings = data.pairings.filter((p) => p.workspace_id !== W1);
    writePairings(t.m.env, data); // the crash: pairing gone, mark still W1
    assert.deepEqual(Object.values(marks(t.m)), [W1]);
    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    assert.equal(sentTo(t.w2).length, 1);
    assert.deepEqual(Object.values(marks(t.m)), [W2]);
    const status = JSON.parse((await runSync(['status'], t.m, { store: t.store })).out);
    assert.equal(status.workspaces.length, 1);
  } finally { await t.close(); }
});
