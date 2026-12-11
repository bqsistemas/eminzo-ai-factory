// `eminzo sync status`, revoked credentials (401), configuration errors (404) and the backfill after a pairing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  OTHER_WORKSPACE_ID, WORKSPACE_ID, answer, clock, fakeWeb, machine, memoryStore, pair, runSync, syncCliAsync,
} from './helpers/fake-web.js';

const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const batches = (web) => web.to('/v1/sync/batches');
const status = async (m, store) => {
  const res = await runSync(['status'], m, { store });
  assert.equal(res.code, 0, res.err);
  return JSON.parse(res.out);
};
const of = (s, id) => s.workspaces.find((w) => w.workspace?.id === id || w.url.includes(String(id)));

/** One machine paired with two webs: W1 and W2 (two servers, two workspaces). W2, the last login, is the active one. */
async function twoWorkspaces() {
  const w1 = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, repositories: ['acme/api'] });
  const w2 = await fakeWeb({ workspaceId: WORKSPACE_ID, repositories: ['acme/api'] });
  const m = machine();
  m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
  m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
  const store = memoryStore();
  await pair(m, w1, store);
  await pair(m, w2, store);
  return { w1, w2, m, store, close: async () => { await w1.close(); await w2.close(); } };
}

test('AC-7: a 401 marks W1 revoked without retrying, W2 still gets its jobs, W1 is never asked again and status shows it', async () => {
  const t = await twoWorkspaces();
  try {
    t.w1.on('GET /v1/sync/repositories', answer(401, { error: 'unauthorized' }));
    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 1, 'a workspace failed');
    assert.match(res.err, /revoked/);
    assert.match(res.err, /eminzo sync login/);
    assert.equal(t.w1.to('/v1/sync/repositories').length, 1, 'no retry after a 401');
    assert.equal(batches(t.w1).length, 0);
    assert.equal(batches(t.w2).length, 1);
    assert.equal(batches(t.w2)[0].body.events.length, 2);
    const saved = t.m.pairings().pairings.find((p) => p.workspace_id === OTHER_WORKSPACE_ID);
    assert.equal(saved.revoked, true);
    assert.match(saved.revoked_at, /^\d{4}-/);

    const before = t.w1.requests.length;
    const next = await runSync([], t.m, { store: t.store });
    assert.equal(next.code, 0, next.err);
    assert.equal(t.w1.requests.length, before, 'no request to the revoked workspace');

    const s = await status(t.m, t.store);
    assert.equal(t.w1.requests.length, before, 'status does not ask a revoked workspace either');
    assert.equal(s.paired, true);
    const w1 = s.workspaces.find((w) => w.url === t.w1.url);
    const w2 = s.workspaces.find((w) => w.url === t.w2.url);
    assert.equal(w1.revoked, true);
    assert.equal(w1.reachable, false);
    assert.equal(w2.revoked, false);
    assert.equal(w2.reachable, true);
    assert.equal(w2.pending, 0);
    assert.ok(!JSON.stringify(s).includes('S'.repeat(43)), 'no credential in status');
  } finally { await t.close(); }
});

test('AC-7: a 503 that never ends is not a revocation; a 404 is a sync.url error that leaves the jobs pending', async () => {
  const t = await twoWorkspaces();
  try {
    // The jobs go to the active workspace only (issue #125): W1 is made active so its POST is the one that fails.
    assert.equal((await runSync(['use', OTHER_WORKSPACE_ID], t.m)).code, 0);
    t.w1.on('POST /v1/sync/batches', answer(503, { error: 'unavailable' }));
    t.w2.on('GET /v1/sync/repositories', answer(404, { error: 'not_found' }));
    const c = clock();
    const res = await runSync([], t.m, { store: t.store, clock: c, sleep: c.sleep, now: c.now });
    assert.equal(res.code, 1);
    assert.equal(batches(t.w1).length, 5, 'five attempts');
    assert.match(res.err, /404/);
    assert.match(res.err, /sync\.url/);
    for (const p of t.m.pairings().pairings) assert.equal(p.revoked, false, p.url);
    const s = await status(t.m, t.store);
    assert.equal(of(s, OTHER_WORKSPACE_ID).pending, 2, 'W1 still pending');
    const w2 = s.workspaces.find((w) => w.url === t.w2.url);
    assert.equal(w2.revoked, false);
    assert.equal(w2.reachable, false);
  } finally { await t.close(); }
});

test('AC-8: after a login the backfill goes in pages (priority backfill, a pause between pages), each event once, then live; re-pairing repeats the same event_ids', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    const N = 3;
    for (let i = 1; i <= N; i++) m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    m.add('acme/other', { id: '009-job', issue: 9, updated: T(9) });
    const store = memoryStore();
    await pair(m, web, store);

    const before = await status(m, store);
    assert.equal(before.paired, true);
    assert.equal(before.workspaces.length, 1);
    const w = before.workspaces[0];
    assert.equal(w.pending, N);
    assert.equal(w.backfill, true);
    assert.deepEqual(w.workspace, { id: WORKSPACE_ID, slug: 'acme', name: 'Acme', kind: 'organization' });
    assert.deepEqual(w.person, { id: 'u-1', login: 'alex', first_name: 'Alex', last_name: 'Doe' });
    assert.equal(w.reachable, true);
    assert.equal(w.revoked, false);
    assert.equal(w.url, web.url);
    assert.match(w.instance_id, /^[0-9a-f-]{36}$/);

    const c = clock();
    const res = await runSync([], m, { store, clock: c, sleep: c.sleep, now: c.now, limits: { events: 1 }, pauseMs: 250 });
    assert.equal(res.code, 0, res.err);
    assert.equal(batches(web).length, N);
    for (const b of batches(web)) assert.equal(b.body.priority, 'backfill');
    assert.deepEqual(c.sleeps, [250, 250], 'a pause between pages');
    const sent = batches(web).flatMap((b) => b.body.events.map((e) => e.event_id));
    assert.equal(new Set(sent).size, N, 'each event_id once');
    assert.equal(sent.length, N);

    const after = (await status(m, store)).workspaces[0];
    assert.equal(after.pending, 0);
    assert.equal(after.backfill, false);
    assert.equal(after.workspace.slug, 'acme');
    assert.equal(after.person.login, 'alex');

    await pair(m, web, store);
    assert.equal((await status(m, store)).workspaces[0].backfill, true);
    assert.equal((await status(m, store)).workspaces[0].pending, N);
    const again = await runSync([], m, { store, limits: { events: 1 } });
    assert.equal(again.code, 0, again.err);
    const resent = batches(web).slice(N).flatMap((b) => b.body.events.map((e) => e.event_id));
    assert.deepEqual([...resent].sort(), [...sent].sort(), 'the same event_ids');
    assert.equal(web.events.size, N, 'the web, deduplicating by event_id, ends with N events');
    assert.equal(m.pairings().pairings.length, 1, 'one pairing');

    m.add('acme/api', { id: '001-job', issue: 1, updated: T(30) });
    const live = await runSync([], m, { store });
    assert.equal(live.code, 0, live.err);
    assert.equal(batches(web).at(-1).body.priority, 'live');
    assert.equal(batches(web).at(-1).body.events.length, 1);
  } finally { await web.close(); }
});

test('AC-8: --dry-run with a paired workspace and sync.url set asks the web nothing', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    await pair(m, web, memoryStore());
    const count = web.requests.length;
    const res = await syncCliAsync(['--dry-run'], m);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).length, 1);
    assert.equal(web.requests.length, count, 'no request');
  } finally { await web.close(); }
});

test('AC-7: status with no pairing says paired false and exits 0; status takes no option', async () => {
  const m = machine();
  const res = await syncCliAsync(['status'], m);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), { paired: false, active: null, needs_use: false, workspaces: [] });
  const wrong = await syncCliAsync(['status', '--json'], m);
  assert.equal(wrong.status, 2);
  assert.equal(wrong.stdout, '');
});

test('a 3xx is a sync.url error: never followed (the credential does not reach the other host), not retried, not a revocation', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  const elsewhere = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const store = memoryStore();
    await pair(m, web, store);
    web.on('GET /v1/sync/repositories', answer(307, {}, { location: `${elsewhere.url}/v1/sync/repositories` }));
    const res = await runSync([], m, { store });
    assert.equal(res.code, 1);
    assert.match(res.err, /redirect/);
    assert.equal(web.to('/v1/sync/repositories').length, 1);
    assert.equal(elsewhere.requests.length, 0);
    assert.equal(m.pairings().pairings[0].revoked, false);
  } finally { await web.close(); await elsewhere.close(); }
});
