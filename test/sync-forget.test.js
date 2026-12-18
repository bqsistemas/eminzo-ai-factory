// `eminzo sync login --url <address>` and `eminzo sync forget <address>`: pair with the web the caller names, and remove a
// pairing (and its credential and the job marks) without the network. Simulated webs, no real store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { confirmedFor, destinationsFor } from '../factory/lib/index-db.js';
import { credentialKey } from '../factory/lib/sync-local.js';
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
    assert.ok(body.removed[0].slug === null || body.removed[0].slug === 'old');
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
