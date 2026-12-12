// One active workspace per computer (`eminzo sync use`) and one destination mark per job (sync_destination): every job
// goes to one workspace only, the one that was active when it was first saved or first sent. Simulated webs, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { claimDestination, confirmedFor, destinationsFor, recordShared, setSwitch } from '../factory/lib/index-db.js';
import { markRevoked, saveRemote, setBackfill } from '../factory/lib/sync-local.js';
import { markOnSave, syncOnSave } from '../factory/lib/sync-on-save.js';
import {
  OTHER_WORKSPACE_ID, WORKSPACE_ID, credentialFor, fakeStoreCommands, fakeWeb, machine, memoryStore, pair, runSync, syncCliAsync,
} from './helpers/fake-web.js';

const W1 = OTHER_WORKSPACE_ID;
const W2 = WORKSPACE_ID;
const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const EVENT = (issue, updated, slug = 'acme/api') => `github.com/${slug}#${issue}@${updated}`;
const batches = (web) => web.to('/v1/sync/batches');
const sent = (web) => batches(web).flatMap((b) => b.body.events.map((e) => e.event_id));
const v1 = (web) => web.requests.filter((r) => r.path.startsWith('/v1/'));
const marks = (m) => Object.fromEntries(destinationsFor(m.index) ?? []);
const syncFile = (m) => join(m.home, '.eminzo/sync.json');
const bytes = (m) => readFileSync(syncFile(m));

/** One machine paired with W1 and then W2 (two webs): W2, the last login, is the active one. */
async function two({ r1 = ['acme/api'], r2 = ['acme/api'], p2 = [], s1 = 'one', s2 = 'two', c1 } = {}) {
  const w1 = await fakeWeb({ workspaceId: W1, repositories: r1, slug: s1, credential: c1 });
  const w2 = await fakeWeb({ workspaceId: W2, repositories: r2, pending: p2, slug: s2 });
  const m = machine();
  const store = memoryStore();
  await pair(m, w1, store);
  await pair(m, w2, store);
  return { w1, w2, m, store, close: async () => { await w1.close(); await w2.close(); } };
}

async function status(m, store) {
  const res = await runSync(['status'], m, { store });
  assert.equal(res.code, 0, res.err);
  return JSON.parse(res.out);
}
const wsOf = (s, web) => s.workspaces.find((w) => w.url === web.url);

async function hook(m, store, extra = {}) {
  let err = '';
  const result = await syncOnSave({ env: m.env, store, err: (t) => { err += t; }, ...extra });
  return { ...result, err };
}

/** sync.json as an eminzo before this change wrote it: no `active` key. */
function forgetActive(m) {
  const data = JSON.parse(readFileSync(syncFile(m), 'utf8'));
  delete data.active;
  writeFileSync(syncFile(m), `${JSON.stringify(data, null, 2)}\n`);
}

test('AC-1: use sets and prints the active workspace locally, refuses unknown, ambiguous, revoked and not_paired without touching sync.json; login sets it; other writes keep it', async () => {
  const t = await two({ s1: 'acme', s2: 'acme' });
  try {
    await status(t.m, t.store); // the slugs are known only after a GET
    const requests = t.w1.requests.length + t.w2.requests.length;
    let gets = 0;
    const store = { ...t.store, get(key) { gets++; return t.store.get(key); }, put() { gets++; return true; } };
    let fetches = 0;
    const fetch = async () => { fetches++; throw new Error('no network'); };
    const run = (args, m = t.m) => runSync(['use', ...args], m, { store, fetch });

    const set = await run([W1.toUpperCase()]);
    assert.equal(set.code, 0, set.err);
    const shown = { active: { url: t.w1.url, workspace_id: W1, slug: 'acme' }, needs_use: false, error: null };
    assert.deepEqual(JSON.parse(set.out), shown);
    assert.deepEqual(t.m.pairings().active, { url: t.w1.url, workspace_id: W1 });

    const print = await run([]);
    assert.equal(print.code, 0, print.err);
    assert.deepEqual(JSON.parse(print.out), shown);

    const unknownId = '11111111-2222-4333-8444-555555555555';
    const before = bytes(t.m);
    for (const [arg, error] of [[unknownId, 'unknown'], ['ACME', 'ambiguous']]) {
      const res = await run([arg]);
      assert.equal(res.code, 1, arg);
      assert.deepEqual(JSON.parse(res.out), { ...shown, error }, arg);
      assert.match(res.err, /^sync use: /, arg);
      assert.ok(!res.err.includes(arg) && !res.out.includes(arg), `${arg}: the argument is never repeated`);
      assert.deepEqual(bytes(t.m), before, `${arg}: sync.json unchanged`);
    }

    // Every other write of sync.json keeps the active workspace.
    setBackfill(t.m.env, t.w1.url, W1, false);
    assert.deepEqual(t.m.pairings().active, { url: t.w1.url, workspace_id: W1 }, 'after setBackfill');
    saveRemote(t.m.env, t.w1.url, W1, {
      workspace: { id: W1, slug: 'acme', name: 'Acme', kind: 'organization' }, user: { id: 'u-1', login: 'alex', first_name: null, last_name: null }, repositories: [],
    });
    assert.deepEqual(t.m.pairings().active, { url: t.w1.url, workspace_id: W1 }, 'after saveRemote');
    markRevoked(t.m.env, t.w2.url, W2);
    assert.deepEqual(t.m.pairings().active, { url: t.w1.url, workspace_id: W1 }, 'after markRevoked');

    const revokedBefore = bytes(t.m);
    const revoked = await run([W2]);
    assert.equal(revoked.code, 1);
    assert.equal(JSON.parse(revoked.out).error, 'revoked');
    assert.deepEqual(bytes(t.m), revokedBefore, 'revoked: sync.json unchanged');

    const lonely = machine();
    const none = await run([W1], lonely);
    assert.equal(none.code, 1);
    assert.deepEqual(JSON.parse(none.out), { active: null, needs_use: false, error: 'not_paired' });
    assert.equal(existsSync(syncFile(lonely)), false, 'not_paired writes nothing');

    for (const args of [['a', 'b'], ['-x'], ['--json'], ['a\u0007b'], ['x'.repeat(257)], ['']]) {
      const res = await run(args);
      assert.equal(res.code, 2, JSON.stringify(args));
      assert.equal(res.out, '');
      assert.ok(!String(res.message).includes('\u0007') && !String(res.message).includes('x'.repeat(257)), 'never echoed');
    }

    assert.equal(t.w1.requests.length + t.w2.requests.length, requests, 'use asks the web nothing');
    assert.equal(fetches, 0, 'no fetch');
    assert.equal(gets, 0, 'the secure store is not asked');

    if (process.platform !== 'win32') {
      const fake = fakeStoreCommands(t.m.dir);
      const cli = await syncCliAsync(['use', W1], t.m, { PATH: `${fake.bindir}:${process.env.PATH}` });
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(JSON.parse(cli.stdout).active.workspace_id, W1);
      assert.equal(existsSync(fake.log), false, 'the CLI never runs the store command for use');
    }

    await pair(t.m, t.w2, t.store);
    assert.deepEqual(t.m.pairings().active, { url: t.w2.url, workspace_id: W2 }, 'a new login makes its workspace active');
  } finally { await t.close(); }
});

test('a job is marked only where its repository is registered or pending and not switched off; later it takes the mark where it is registered', async () => {
  const t = await two({ r1: ['acme/other'], r2: ['acme/api'] });
  try {
    const at = T(0);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    markOnSave(t.m.env, 'acme/api#1');
    assert.deepEqual(marks(t.m), {}, 'no state kept for the repository: unknown, no mark');
    for (const state of ['declined', 'none']) {
      recordShared(W2, 'acme/api', { state, at }, t.m.index);
      markOnSave(t.m.env, 'acme/api#1');
      assert.deepEqual(marks(t.m), {}, `${state}: no mark`);
    }
    recordShared(W2, 'acme/api', { state: 'registered', at }, t.m.index);
    setSwitch(W2, ['acme/api'], 'off', t.m.index);
    markOnSave(t.m.env, 'acme/api#1');
    assert.deepEqual(marks(t.m), {}, 'switched off here: no mark');
    setSwitch(W2, ['acme/api'], 'on', t.m.index);
    markOnSave(t.m.env, 'acme/api#1');
    assert.deepEqual(marks(t.m), { 'acme/api#1': W2 }, 'registered and on: marked');

    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    recordShared(W2, 'acme/api', { state: 'pending', at }, t.m.index);
    markOnSave(t.m.env, 'acme/api#2');
    assert.equal(marks(t.m)['acme/api#2'], W2, 'pending counts as shared');

    // Unmarked job of a repository only W1 has registered: it stays unmarked and goes nowhere from here.
    t.m.add('acme/other', { id: '003-job', issue: 3, updated: T(3) });
    markOnSave(t.m.env, 'acme/other#3');
    assert.equal(marks(t.m)['acme/other#3'], undefined);
    t.m.add('acme/api', { id: '004-job', issue: 4, updated: T(4) });
    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    assert.equal(marks(t.m)['acme/other#3'], undefined, 'the send path of the active W2 does not claim a job of a repository it does not have');
    assert.equal(marks(t.m)['acme/api#4'], W2, 'a job of a repository registered in W2 is claimed right before its POST');
  } finally { await t.close(); }
});

test('AC-2: a job goes to the workspace active at its first save; after use W1 it stays with W2 and new jobs go to W1; the events are those of --dry-run', async () => {
  const t = await two();
  try {
    for (const w of [W1, W2]) recordShared(w, 'acme/api', { state: 'registered', at: T(0) }, t.m.index);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    markOnSave(t.m.env, 'acme/api#1');
    assert.deepEqual(marks(t.m), { 'acme/api#1': W2 });

    assert.equal((await runSync(['use', W1], t.m)).code, 0);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(5) });
    markOnSave(t.m.env, 'acme/api#1');
    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    markOnSave(t.m.env, 'acme/api#2');
    assert.deepEqual(marks(t.m), { 'acme/api#1': W2, 'acme/api#2': W1 }, 'the mark of job 1 did not move');

    for (let i = 0; i < 2; i++) {
      const res = await runSync([], t.m, { store: t.store });
      assert.equal(res.code, 0, res.err);
    }
    assert.deepEqual(sent(t.w2), [EVENT(1, T(5))], 'W2 gets job 1 once');
    assert.deepEqual(sent(t.w1), [EVENT(2, T(2))], 'W1 gets job 2 only');

    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(9) });
    assert.equal((await runSync([], t.m, { store: t.store })).code, 0);
    assert.deepEqual(sent(t.w2), [EVENT(1, T(5)), EVENT(1, T(9))], 'once per updated, still W2');
    assert.deepEqual(sent(t.w1), [EVENT(2, T(2))]);

    const dry = await syncCliAsync(['--dry-run'], t.m);
    assert.equal(dry.status, 0, dry.stderr);
    const byId = (a, b) => (a.event_id < b.event_id ? -1 : 1);
    const last = [batches(t.w2).at(-1).body.events[0], batches(t.w1).at(-1).body.events[0]];
    assert.deepEqual([...last].sort(byId), [...JSON.parse(dry.stdout)].sort(byId), 'the same events as --dry-run');
    for (const event of batches(t.w1).concat(batches(t.w2)).flatMap((b) => b.body.events)) {
      assert.ok(!JSON.stringify(event).includes(W1) && !JSON.stringify(event).includes(W2), 'no destination in the event');
    }
  } finally { await t.close(); }
});

test('AC-3: a job marked W1 that W1 does not take (not registered, switched off, revoked by a 401) never goes to W2 and stays here', async () => {
  const cases = {
    'not registered': { r1: ['acme/other'] },
    off: {},
    revoked: {},
  };
  for (const [label, options] of Object.entries(cases)) {
    const t = await two(options);
    try {
      t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
      t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
      assert.ok(claimDestination(W1, ['acme/api#1'], T(0), t.m.index).has('acme/api#1'));
      if (label === 'off') assert.ok(setSwitch(W1, ['acme/api'], 'off', t.m.index));
      if (label === 'revoked') t.w1.state.credential = credentialFor(W1, 'X');

      await runSync([], t.m, { store: t.store });
      t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(3) });
      await hook(t.m, t.store);

      const all = [...sent(t.w1), ...sent(t.w2)];
      assert.ok(!all.some((id) => id.startsWith('github.com/acme/api#1@')), `${label}: job 1 left: ${all}`);
      assert.deepEqual(sent(t.w2), [EVENT(2, T(2))], `${label}: W2 still gets its own job`);
      assert.equal(confirmedFor(W1, t.m.index).has('acme/api#1'), false, label);
      assert.equal(confirmedFor(W2, t.m.index).has('acme/api#1'), false, label);
      assert.equal(marks(t.m)['acme/api#1'], W1, `${label}: the mark did not move`);

      const s = await status(t.m, t.store);
      assert.equal(wsOf(s, t.w1).marked, 1, `${label}: marked of W1`);
      assert.equal(wsOf(s, t.w2).pending, 0, `${label}: not pending for W2`);
      if (label === 'revoked') assert.equal(wsOf(s, t.w1).revoked, true);
    } finally { await t.close(); }
  }
});

test('AC-4: a job without a mark takes the active workspace before its POST, so a lost answer and a later use W1 never send it to W1; one left out of every batch keeps no mark', async () => {
  const t = await two({ p2: ['acme/app'] });
  try {
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    t.m.add('acme/app', { id: '003-app', issue: 3, updated: T(3) });
    assert.deepEqual(marks(t.m), {});
    const atPost = [];
    t.w2.on('POST /v1/sync/batches', () => { atPost.push(marks(t.m)); return { destroy: true }; });
    const lost = await runSync([], t.m, { store: t.store });
    assert.equal(lost.code, 1, 'the connection was cut');
    assert.ok(atPost.length >= 1);
    assert.deepEqual(atPost[0], { 'acme/api#1': W2, 'acme/api#2': W2 }, 'the mark was written before the POST');
    assert.equal(confirmedFor(W2, t.m.index).size, 0);

    t.w2.reset('POST /v1/sync/batches');
    assert.equal((await runSync(['use', W1], t.m)).code, 0);
    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(sent(t.w1), [], 'nothing reaches W1');
    assert.deepEqual(new Set(sent(t.w2)), new Set([EVENT(1, T(1)), EVENT(2, T(2))]), 'the jobs reach W2 only');
    assert.equal(marks(t.m)['acme/app#3'], undefined, 'a job of a repository that waits took no mark');
  } finally { await t.close(); }

  const h = await two();
  try {
    for (let i = 1; i <= 3; i++) h.m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    const res = await hook(h.m, h.store, { limits: { events: 1 } });
    assert.equal(res.err, '');
    assert.deepEqual(sent(h.w2), [EVENT(3, T(3))], 'one batch, newest first');
    assert.deepEqual(marks(h.m), { 'acme/api#3': W2 }, 'only the job in the batch took a mark');
    assert.deepEqual(sent(h.w1), []);
  } finally { await h.close(); }
});

test('AC-5: two pairings and none active: no job without a mark leaves or takes one, marked jobs still go, one line asks for use, exit 0; status says it', async () => {
  const t = await two();
  try {
    forgetActive(t.m);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    claimDestination(W1, ['acme/api#2'], T(0), t.m.index);

    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    assert.equal(res.err.split('\n').filter((l) => /eminzo sync use/.test(l)).length, 1, res.err);
    assert.match(res.err, /^sync: .*eminzo sync use/m);
    assert.deepEqual(sent(t.w1), [EVENT(2, T(2))], 'the marked job goes to its workspace');
    assert.deepEqual(sent(t.w2), []);
    assert.deepEqual(marks(t.m), { 'acme/api#2': W1 }, 'no new mark');

    t.m.add('acme/api', { id: '003-job', issue: 3, updated: T(3) });
    markOnSave(t.m.env, 'acme/api#3');
    const saved = await hook(t.m, t.store);
    assert.equal(saved.err, '', 'the save attempt stays silent');
    assert.deepEqual(sent(t.w2), []);
    assert.deepEqual(marks(t.m), { 'acme/api#2': W1 });

    const s = await status(t.m, t.store);
    assert.equal(s.active, null);
    assert.equal(s.needs_use, true);
    for (const w of s.workspaces) assert.equal(w.active, false);
    assert.equal(wsOf(s, t.w2).pending, 0, 'no job without a mark is pending for a workspace that is not active');
    const shown = await runSync(['use'], t.m);
    assert.deepEqual(JSON.parse(shown.out), { active: null, needs_use: true, error: null });
  } finally { await t.close(); }
});

test('AC-6: one pairing and a sync.json without active: everything pending goes as today, backfill included, and status shows it active', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  try {
    const m = machine();
    for (let i = 1; i <= 3; i++) m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    const store = memoryStore();
    await pair(m, web, store);
    forgetActive(m);
    assert.equal(Object.hasOwn(m.pairings(), 'active'), false);

    const res = await runSync([], m, { store, limits: { events: 1 } });
    assert.equal(res.code, 0, res.err);
    assert.doesNotMatch(res.err, /sync use/);
    assert.equal(batches(web).length, 3);
    for (const b of batches(web)) assert.equal(b.body.priority, 'backfill');
    assert.equal(m.pairings().pairings[0].backfill, false, 'the backfill ended');

    m.add('acme/api', { id: '004-job', issue: 4, updated: T(4) });
    const saved = await hook(m, store);
    assert.equal(saved.err, '');
    assert.deepEqual(sent(web).at(-1), EVENT(4, T(4)));
    assert.deepEqual(new Set(Object.values(marks(m))), new Set([WORKSPACE_ID]));

    const s = await status(m, store);
    assert.deepEqual(s.active, { url: web.url, workspace_id: WORKSPACE_ID, slug: 'acme' });
    assert.equal(s.needs_use, false);
    assert.equal(s.workspaces[0].active, true);
    assert.equal(s.workspaces[0].pending, 0);
    assert.equal(s.workspaces[0].marked, 0);
  } finally { await web.close(); }
});

test('AC-7: with two credentials each web gets only its own Bearer and only the jobs of its mark; status has the new fields and keeps the old; no credential leaks', async () => {
  const c1 = credentialFor(W1, 'Q');
  const t = await two({ c1 });
  try {
    const c2 = credentialFor(W2);
    for (let i = 1; i <= 3; i++) t.m.add('acme/api', { id: `00${i}-job`, issue: i, updated: T(i) });
    claimDestination(W1, ['acme/api#1'], T(0), t.m.index);
    claimDestination(W2, ['acme/api#2'], T(0), t.m.index);

    const res = await runSync([], t.m, { store: t.store });
    assert.equal(res.code, 0, res.err);
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(10) });
    t.m.add('acme/api', { id: '004-job', issue: 4, updated: T(11) });
    const saved = await hook(t.m, t.store);
    assert.equal(saved.err, '');

    for (const [web, credential] of [[t.w1, c1], [t.w2, c2]]) {
      for (const r of v1(web)) assert.equal(r.headers.authorization, `Bearer ${credential}`, web.url);
    }
    assert.deepEqual(new Set(sent(t.w1)), new Set([EVENT(1, T(1)), EVENT(1, T(10))]));
    assert.deepEqual(new Set(sent(t.w2)), new Set([EVENT(2, T(2)), EVENT(3, T(3)), EVENT(4, T(11))]));

    const st = await runSync(['status'], t.m, { store: t.store });
    const s = JSON.parse(st.out);
    assert.deepEqual(Object.keys(s), ['paired', 'active', 'needs_use', 'workspaces']);
    assert.deepEqual(s.active, { url: t.w2.url, workspace_id: W2, slug: 'two' });
    assert.equal(s.needs_use, false);
    for (const w of s.workspaces) {
      for (const field of ['url', 'workspace', 'person', 'instance_id', 'revoked', 'reachable', 'pending', 'backfill', 'waiting', 'repositories', 'active', 'marked']) {
        assert.ok(Object.hasOwn(w, field), field);
      }
    }
    assert.equal(wsOf(s, t.w1).active, false);
    assert.equal(wsOf(s, t.w2).active, true);
    assert.equal(wsOf(s, t.w1).marked, 0);

    const secrets = [c1, c2].map((c) => c.split('.')[1]);
    const index = [t.m.index, `${t.m.index}-wal`].filter(existsSync).map((f) => readFileSync(f).toString('latin1')).join('');
    for (const secret of secrets) {
      for (const [where, text] of [['stdout', res.out + st.out], ['stderr', res.err + st.err + saved.err], ['sync.json', bytes(t.m).toString()], ['index', index]]) {
        assert.ok(!text.includes(secret), `no credential in ${where}`);
      }
    }
  } finally { await t.close(); }
});

test('markOnSave with a revoked active pairing: the single live pairing takes over; with none live there is no mark', async () => {
  const t = await two();
  try {
    for (const w of [W1, W2]) recordShared(w, 'acme/api', { state: 'registered', at: T(0) }, t.m.index);
    markRevoked(t.m.env, t.w2.url, W2); // W2 was the active one
    t.m.add('acme/api', { id: '001-job', issue: 1, updated: T(1) });
    markOnSave(t.m.env, 'acme/api#1');
    assert.deepEqual(marks(t.m), { 'acme/api#1': W1 }, 'W1 is the only live pairing, so it is the active one');

    markRevoked(t.m.env, t.w1.url, W1);
    t.m.add('acme/api', { id: '002-job', issue: 2, updated: T(2) });
    markOnSave(t.m.env, 'acme/api#2');
    assert.deepEqual(marks(t.m), { 'acme/api#1': W1 }, 'no live pairing: no mark');
  } finally { await t.close(); }
});
