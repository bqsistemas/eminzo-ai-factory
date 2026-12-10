// `eminzo sync`: the pending snapshots of the registered repositories go to each paired workspace, in batches, with retries.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { snapshotSchema } from '../factory/lib/job-snapshot.js';
import { validate } from '../factory/lib/json-schema.js';
import { confirmedFor } from '../factory/lib/index-db.js';
import {
  WORKSPACE_ID, answer, clock, credentialFor, fakeStoreCommands, fakeWeb, machine, memoryStore, pair, runSync, syncCliAsync,
} from './helpers/fake-web.js';

const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const ids = (req) => req.body.events.map((e) => e.event_id);
const batches = (web) => web.to('/v1/sync/batches');

/** A machine with jobs of acme/api (registered; job 1 indexed twice) and acme/other (not registered), paired with `web`. */
async function world(web, store = memoryStore()) {
  const m = machine();
  m.add('acme/api', { id: '001-first', issue: 1, updated: T(1) });
  m.add('acme/api', { id: '001-again', issue: 1, updated: T(5) });
  m.add('acme/api', { id: '002-second', issue: 2, updated: T(2) });
  m.add('acme/other', { id: '003-third', issue: 3, updated: T(3) });
  await pair(m, web, store);
  return { m, store };
}

test('AC-5: a credential missing from the store sends nothing, exits 1 and does not mark the pairing revoked', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m } = await world(web);
    const res = await runSync([], m, { store: memoryStore() });
    assert.equal(res.code, 1);
    assert.match(res.err, /secure store/);
    assert.match(res.err, /eminzo sync login/);
    assert.equal(web.requests.filter((r) => r.path.startsWith('/v1/')).length, 0);
    assert.equal(m.pairings().pairings[0].revoked, false);
  } finally { await web.close(); }
});

test('AC-5: send, then nothing to send, a rejected event is not sent again, an updated job goes alone', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m, store } = await world(web);
    const credential = credentialFor(WORKSPACE_ID);
    const first = await runSync([], m, { store });
    assert.equal(first.code, 0, first.err);
    assert.equal(batches(web).length, 1);
    const [batch] = batches(web);
    assert.deepEqual(ids(batch), [`github.com/acme/api#1@${T(5)}`, `github.com/acme/api#2@${T(2)}`]);
    assert.deepEqual(validate(snapshotSchema(), batch.body), [], 'the batch validates against the pinned schema');
    assert.ok(batch.body.events.length <= 100 && Buffer.byteLength(batch.raw) <= 1048576);
    for (const r of web.requests.filter((q) => q.path.startsWith('/v1/'))) {
      assert.equal(r.headers.authorization, `Bearer ${credential}`);
      assert.ok(!r.url.includes(credential.split('.')[1]), 'not in the URL');
      assert.ok(!r.raw.includes(credential.split('.')[1]), 'not in the body');
      assert.equal(r.headers['content-type'], 'application/json');
    }
    assert.ok(!first.out.includes(credential) && !first.err.includes(credential));

    const second = await runSync([], m, { store });
    assert.equal(second.code, 0, second.err);
    assert.equal(batches(web).length, 1, 'nothing pending: no batch');

    m.add('acme/api', { id: '004-fourth', issue: 4, updated: T(4) });
    web.state.rejected.add(`github.com/acme/api#4@${T(4)}`);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(batches(web).length, 2);
    assert.deepEqual(ids(batches(web)[1]), [`github.com/acme/api#4@${T(4)}`]);
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(batches(web).length, 2, 'a rejected event is not sent again');

    m.add('acme/api', { id: '002-second', issue: 2, updated: T(9) });
    assert.equal((await runSync([], m, { store })).code, 0);
    assert.equal(batches(web).length, 3);
    assert.deepEqual(ids(batches(web)[2]), [`github.com/acme/api#2@${T(9)}`], 'only the updated job');
    assert.ok(!web.requests.some((r) => r.raw.includes('acme/other') || r.raw.includes('"other"')), 'acme/other never left');
  } finally { await web.close(); }
});

test('AC-5: with small injected limits the pending jobs are split into several valid batches', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    for (let i = 1; i <= 5; i++) m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    const store = memoryStore();
    await pair(m, web, store);
    const byCount = await runSync([], m, { store, limits: { events: 2 } });
    assert.equal(byCount.code, 0, byCount.err);
    assert.deepEqual(batches(web).map((b) => b.body.events.length), [2, 2, 1]);

    const web2 = await fakeWeb({ repositories: ['acme/api'] });
    try {
      const m2 = machine();
      for (let i = 1; i <= 5; i++) m2.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
      await pair(m2, web2, store);
      const limit = 1100; // about two events of these jobs (466 bytes each) and the envelope
      const bySize = await runSync([], m2, { store, limits: { bytes: limit } });
      assert.equal(bySize.code, 0, bySize.err);
      assert.ok(batches(web2).length > 1, `${batches(web2).length} batches`);
      for (const b of batches(web2)) {
        assert.ok(Buffer.byteLength(b.raw) <= limit, `${Buffer.byteLength(b.raw)} bytes`);
        assert.deepEqual(validate(snapshotSchema(), b.body), []);
      }
      assert.equal(batches(web2).flatMap(ids).length, 5, 'every job once');
    } finally { await web2.close(); }
  } finally { await web.close(); }
});

test('AC-5: through the CLI and the system store command: sent; without pairings nothing is asked and the exit is 1', async () => {
  if (process.platform === 'win32') return;
  const web = await fakeWeb({ repositories: ['acme/api'] });
  web.on('POST /api/device/code', () => answer(200, { device_code: 'D'.repeat(43), user_code: 'ABCD-EFGH', verification_uri: `${web.url}/share`, expires_in: 900, interval: 0 }));
  try {
    const lonely = machine();
    lonely.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    const none = await syncCliAsync([], lonely);
    assert.equal(none.status, 1);
    assert.match(none.stderr, /not paired/);
    assert.equal(none.stdout, '');
    assert.equal(web.requests.length, 0);

    const m = machine();
    m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    m.add('acme/other', { id: '002-job', issue: 2, updated: T(2) });
    m.setUrl(web.url);
    const fake = fakeStoreCommands(m.dir);
    const PATH = `${fake.bindir}:${process.env.PATH}`;
    const login = await syncCliAsync(['login', '--json'], m, { PATH });
    assert.equal(login.status, 0, login.stderr);
    const sent = await syncCliAsync([], m, { PATH });
    assert.equal(sent.status, 0, sent.stderr);
    assert.deepEqual(batches(web).flatMap(ids), [`github.com/acme/api#1@${T(1)}`]);
    assert.equal(batches(web)[0].headers.authorization, `Bearer ${credentialFor(WORKSPACE_ID)}`);
  } finally { await web.close(); }
});

test('AC-6: a 503 then 202 resends the same batch_id and event_ids after a jittered backoff; a 429 waits Retry-After', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m, store } = await world(web);
    web.on('POST /v1/sync/batches', answer(503, { error: 'unavailable' }), () => null);
    const c = clock();
    const res = await runSync([], m, { store, clock: c, sleep: c.sleep, now: c.now, random: () => 0.5 });
    assert.equal(res.code, 0, res.err);
    const [a, b] = batches(web);
    assert.equal(batches(web).length, 2);
    assert.equal(a.body.batch_id, b.body.batch_id);
    assert.deepEqual(ids(a), ids(b));
    assert.deepEqual(c.sleeps, [500], 'random 0.5 × min(60 s, 1 s × 2^0)');

    m.add('acme/api', { id: '009-later', issue: 9, updated: T(9) });
    web.on('POST /v1/sync/batches', answer(429, { error: 'rate_limited' }, { 'retry-after': '7' }), () => null);
    const c2 = clock();
    const again = await runSync([], m, { store, clock: c2, sleep: c2.sleep, now: c2.now });
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(c2.sleeps, [7000]);
    assert.equal(batches(web)[2].body.batch_id, batches(web)[3].body.batch_id);
  } finally { await web.close(); }
});

test('AC-6: with the web down the run exits 1, nothing is confirmed, and the next run with the web up sends everything', async () => {
  let web = await fakeWeb({ repositories: ['acme/api'] });
  const { m, store } = await world(web);
  const port = web.port;
  await web.close();
  const c = clock();
  const down = await runSync([], m, { store, clock: c, sleep: c.sleep, now: c.now, random: () => 1 });
  assert.equal(down.code, 1);
  assert.deepEqual(c.sleeps, [1000, 2000, 4000, 8000], 'four waits between five attempts');
  assert.equal(confirmedFor(WORKSPACE_ID, m.index).size, 0, 'nothing confirmed');
  web = await fakeWeb({ repositories: ['acme/api'], port });
  try {
    const up = await runSync([], m, { store });
    assert.equal(up.code, 0, up.err);
    assert.deepEqual(batches(web).flatMap(ids), [`github.com/acme/api#1@${T(5)}`, `github.com/acme/api#2@${T(2)}`]);
    assert.equal(confirmedFor(WORKSPACE_ID, m.index).size, 2);
  } finally { await web.close(); }
});

test('AC-5: a store that is missing or does not answer says so and does not ask to pair again; a missing item does', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m, store } = await world(web);
    const gone = await runSync([], m, { store: { available: false, missing: 'secret-tool', put() { throw new Error('x'); }, get: () => null } });
    assert.equal(gone.code, 1);
    assert.match(gone.err, /secret-tool/);
    assert.doesNotMatch(gone.err, /sync login/);
    const silent = await runSync([], m, { store: { ...store, get() { throw new Error('the secure store did not respond when asked to read the credential'); } } });
    assert.equal(silent.code, 1);
    assert.match(silent.err, /did not respond/);
    assert.match(silent.err, /run eminzo sync again/);
    assert.doesNotMatch(silent.err, /sync login/);
    const st = await runSync(['status'], m, { store: { ...store, get() { throw new Error('no answer'); } } });
    assert.equal(st.code, 0, st.err);
    assert.equal(JSON.parse(st.out).workspaces[0].reachable, false);
    assert.equal(web.requests.filter((r) => r.path.startsWith('/v1/')).length, 0);
    assert.equal(m.pairings().pairings[0].revoked, false);
  } finally { await web.close(); }
});

test('AC-5: text from the web is printed without control characters; with nothing pending the run says so', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m, store } = await world(web);
    web.on('GET /v1/sync/repositories', () => answer(200, {
      workspace: { id: WORKSPACE_ID, slug: 'ac\u001b[31mme\u0007', name: 'Acme\u001b]0;x', kind: 'organization' },
      user: { id: 'u-1', login: 'al\u001bex', first_name: null, last_name: null },
      repositories: [{ host: 'github.com', owner: 'acme', name: 'api' }],
    }));
    const first = await runSync([], m, { store });
    assert.equal(first.code, 0, first.err);
    assert.ok(!/\p{Cc}/u.test(first.err.replace(/\n/g, '')), JSON.stringify(first.err));
    assert.match(first.err, /ac\[31mme/);
    const saved = m.pairings().pairings[0];
    for (const value of [saved.workspace.slug, saved.workspace.name, saved.user.login]) assert.ok(!/\p{Cc}/u.test(value), JSON.stringify(value));
    const second = await runSync([], m, { store });
    assert.equal(second.code, 0, second.err);
    assert.match(second.err, /nothing pending/);
    assert.doesNotMatch(second.err, /0 jobs sent/);
  } finally { await web.close(); }
});

test('AC-5: a job that cannot be sent is reported only for a registered repository', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const { m, store } = await world(web);
    m.add('acme/api', { id: '048-weird', issue: 48, stage: 'not-a-stage', updated: T(8) });
    m.add('acme/other', { id: '049-weird', issue: 49, stage: 'not-a-stage', updated: T(8) });
    const res = await runSync([], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.match(res.err, /^invalid acme\/api#48: \/job\/stage \(enum\)/m);
    assert.doesNotMatch(res.err, /acme\/other/);
  } finally { await web.close(); }
});
