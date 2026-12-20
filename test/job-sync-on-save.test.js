// Every job save sends what is pending to the paired web, from end to end: factory/bin/job in a child process with a
// temporary HOME and index, the system store command faked on PATH, and the simulated web in this process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { confirmedFor, destinationsFor, recordShared } from '../factory/lib/index-db.js';
import { markRevoked } from '../factory/lib/sync-local.js';
import { INTAKE, setup } from './helpers/job-harness.js';
import {
  OTHER_WORKSPACE_ID, WORKSPACE_ID, answer, credentialFor, fakeStoreCommands, fakeWeb, machine, memoryStore, pair,
} from './helpers/fake-web.js';

const SLUG = 'bqsistemas/eminzo-ai-factory'; // the repo of the harness's factory/config.json
const REF = (issue) => `${SLUG}#${issue}`;
const EVENT = (issue, updated) => `github.com/${SLUG}#${issue}@${updated}`;
const CREDENTIAL = credentialFor(WORKSPACE_ID);
const syncLines = (stderr) => stderr.split('\n').filter((l) => l.startsWith('sync:'));
const v1 = (web) => web.requests.filter((r) => r.path.startsWith('/v1/'));
const batches = (web) => web.to('/v1/sync/batches');
const skip = process.platform === 'win32';

/**
 * A factory checkout (the job harness) on a machine paired with `web`: HOME and EMINZO_INDEX_PATH temporary, the store
 * commands faked first on PATH (holding the credential of the pairing), EMINZO_SYNC_ON_SAVE as given (null: unset).
 */
async function world({ web, sync = 'on', paired = true } = {}) {
  const t = setup();
  const m = machine();
  const store = memoryStore();
  if (paired) await pair(m, web, store);
  const fake = fakeStoreCommands(m.dir);
  writeFileSync(fake.file, JSON.stringify(Object.fromEntries(store.map)));
  Object.assign(t.env, {
    HOME: m.home, USERPROFILE: m.home, EMINZO_INDEX_PATH: m.index, PATH: `${fake.bindir}${delimiter}${process.env.PATH}`,
    NODE_TEST_CONTEXT: t.env.NODE_TEST_CONTEXT ?? 'child-v8',
  });
  if (sync === null) delete t.env.EMINZO_SYNC_ON_SAVE;
  else t.env.EMINZO_SYNC_ON_SAVE = sync;
  const storeCalls = () => (existsSync(fake.log) ? readFileSync(fake.log, 'utf8').split('\n').filter(Boolean).length : 0);
  const confirmed = (issue) => confirmedFor(WORKSPACE_ID, m.index)?.get(REF(issue));
  return { t, m, fake, store, storeCalls, confirmed };
}

/** job.json without what differs between two runs by itself (times, temp folders). */
// stage_source holds commit ids and hashes of each world's own repository: they differ between two worlds by design.
const normalized = (w, id) => w.t.raw(id).replaceAll(w.t.dir, '<dir>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/"(head|hash)": "[0-9a-f]{40,64}"/g, '"$1": "<id>"');

async function timed(w, ...args) {
  const start = Date.now();
  const res = await w.t.job(...args);
  return { ...res, took: Date.now() - start };
}

test('AC-1: after a transition and a finish the web has the snapshot of the saved updated, it is confirmed, and exit and stdout are those of off', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const on = await world({ web });
    const off = await world({ web, sync: 'off' });
    const v1Before = v1(web).length;
    const offOut = [];
    off.t.issue(5);
    off.t.issue(7);
    const offRun = async (...args) => { const r = await off.t.job(...args); offOut.push([r.status, r.stdout]); return r.stdout.trim(); };
    const offA = await offRun('new', '5');
    off.t.write(offA, 'intake.md', INTAKE('ACCEPT'));
    await offRun(offA, 'to', 'spec');
    const offB = await offRun('new', '7');
    off.t.write(offB, 'intake.md', INTAKE('REJECT'));
    await offRun(offB, 'to', 'rejected');
    assert.equal(v1(web).length, v1Before, 'off asks nothing');

    const onOut = [];
    on.t.issue(5);
    on.t.issue(7);
    const onRun = async (issue, ...args) => {
      const r = await on.t.job(...args);
      onOut.push([r.status, r.stdout]);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(syncLines(r.stderr), [], r.stderr);
      const id = args[0] === 'new' ? r.stdout.trim() : args[0];
      const job = on.t.json(id);
      assert.ok(web.events.has(EVENT(issue, job.updated)), `the web has ${id} at ${job.updated} after ${args.join(' ')}`);
      assert.equal(web.events.get(EVENT(issue, job.updated)).job.stage, job.stage);
      assert.equal(on.confirmed(issue), job.updated, 'confirmed with the updated of job.json');
      return id;
    };
    const a = await onRun(5, 'new', '5');
    on.t.write(a, 'intake.md', INTAKE('ACCEPT'));
    await onRun(5, a, 'to', 'spec');
    const b = await onRun(7, 'new', '7');
    on.t.write(b, 'intake.md', INTAKE('REJECT'));
    await onRun(7, b, 'to', 'rejected');
    assert.equal(on.t.json(b).stage, 'rejected');
    assert.deepEqual(onOut, offOut, 'the same exit codes and stdout');
  } finally { await web.close(); }
});

test('AC-2: job <id> sync with a new cost sends a new snapshot of the same job, in the same stage, and it stops being pending', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const w = await world({ web });
    w.t.issue(5);
    const id = (await w.t.job('new', '5')).stdout.trim();
    const before = w.t.json(id);
    assert.equal(w.confirmed(5), before.updated);
    const transcript = join(w.t.env.FACTORY_TRANSCRIPTS, 's/subagents/a.jsonl');
    mkdirSync(join(w.t.env.FACTORY_TRANSCRIPTS, 's/subagents'), { recursive: true });
    writeFileSync(transcript, [
      JSON.stringify({ type: 'user', message: { role: 'user', content: `Job folder: factory/jobs/${id}/\n` } }),
      JSON.stringify({ type: 'assistant', message: { id: 'm1', model: 'claude-opus-4-5', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1000, output_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }),
    ].join('\n') + '\n');
    const res = await w.t.job(id, 'sync');
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(syncLines(res.stderr), []);
    const after = w.t.json(id);
    assert.equal(after.stage, before.stage);
    assert.equal(after.cost_status, 'available');
    assert.ok(after.updated > before.updated);
    const event = web.events.get(EVENT(5, after.updated));
    assert.ok(event, 'a new snapshot');
    assert.equal(event.job.stage, before.stage);
    assert.equal(event.job.cost_usd, after.cost_usd);
    assert.equal(event.job.cost_status, 'available');
    assert.equal(w.confirmed(5), after.updated, 'no longer pending');
  } finally { await web.close(); }
});

/** How long `job new` takes with the hook off, as the start-up allowance of the time checks. */
async function baseline(web) {
  const w = await world({ web, sync: 'off' });
  w.t.issue(5);
  const res = await timed(w, 'new', '5');
  return { w, res, id: res.stdout.trim() };
}

/** The checks of AC-3 on one failing `job new 5`. */
function assertBounded(w, res, base, label) {
  assert.equal(res.status, base.res.status, label);
  assert.equal(res.stdout, base.res.stdout, label);
  assert.ok(res.took < base.res.took + 3000 + 2000, `${label}: took ${res.took} ms (off: ${base.res.took} ms)`);
  const lines = syncLines(res.stderr);
  assert.equal(lines.length, 1, `${label}: ${res.stderr}`);
  assert.ok(!res.stderr.includes(CREDENTIAL.split('.')[1]), `${label}: never the credential`);
  const id = res.stdout.trim();
  assert.equal(normalized(w, id), normalized(base.w, base.id), `${label}: the same job.json`);
  assert.equal(w.confirmed(5), undefined, `${label}: still pending`);
  return lines[0];
}

test('AC-3: a web that is down ends the command within the budget, with the same result, one sync line and the job pending', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  const down = await world({ web });
  const base = await baseline(web);
  await web.close();
  down.t.issue(5);
  const res = await timed(down, 'new', '5');
  assert.match(assertBounded(down, res, base, 'down'), /could not be reached/);
});

test('AC-3: a web that does not answer, a store that does not answer, a 429 with Retry-After: one try each, bounded, one line', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const base = await baseline(web);

    const slow = await world({ web });
    web.on('GET /v1/sync/repositories', { hang: true });
    slow.t.issue(5);
    const getsBefore = web.to('/v1/sync/repositories').length;
    const slowRes = await timed(slow, 'new', '5');
    assertBounded(slow, slowRes, base, 'slow web');
    assert.equal(web.to('/v1/sync/repositories').length, getsBefore + 1, 'one GET, no retry');
    web.reset('GET /v1/sync/repositories');

    const limited = await world({ web });
    web.on('POST /v1/sync/batches', answer(429, { error: 'rate_limited' }, { 'retry-after': '120' }));
    limited.t.issue(5);
    const postsBefore = batches(web).length;
    const limitedRes = await timed(limited, 'new', '5');
    assert.match(assertBounded(limited, limitedRes, base, '429'), /429/);
    assert.equal(batches(web).length, postsBefore + 1, 'one POST, no wait for Retry-After');
    web.reset('POST /v1/sync/batches');

    const locked = await world({ web });
    const bindir = join(locked.m.dir, 'stuck-bin');
    mkdirSync(bindir, { recursive: true });
    for (const name of ['security', 'secret-tool']) {
      writeFileSync(join(bindir, name), `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`);
      chmodSync(join(bindir, name), 0o755);
    }
    locked.t.env.PATH = `${bindir}${delimiter}${process.env.PATH}`;
    locked.t.issue(5);
    const v1Before = v1(web).length;
    const lockedRes = await timed(locked, 'new', '5');
    assert.match(assertBounded(locked, lockedRes, base, 'stuck store'), /secure store did not respond/);
    assert.equal(v1(web).length, v1Before, 'no request after the store did not answer');
  } finally { await web.close(); }
});

test('AC-4: a job left pending by a failed send goes with the next save of another job, in that one attempt', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const w = await world({ web });
    web.on('POST /v1/sync/batches', answer(503, { error: 'unavailable' }));
    w.t.issue(5);
    w.t.issue(6);
    const a = await w.t.job('new', '5');
    assert.equal(a.status, 0);
    assert.equal(syncLines(a.stderr).length, 1, a.stderr);
    assert.equal(w.confirmed(5), undefined, 'A is pending');
    web.reset('POST /v1/sync/batches');
    const postsBefore = batches(web).length;
    const b = await w.t.job('new', '6');
    assert.equal(b.status, 0);
    assert.deepEqual(syncLines(b.stderr), [], b.stderr);
    assert.equal(batches(web).length, postsBefore + 1, 'one attempt, one batch');
    const jobA = w.t.json(a.stdout.trim());
    const jobB = w.t.json(b.stdout.trim());
    assert.deepEqual(batches(web).at(-1).body.events.map((e) => e.event_id).sort(), [EVENT(5, jobA.updated), EVENT(6, jobB.updated)].sort());
    assert.equal(w.confirmed(5), jobA.updated);
    assert.equal(w.confirmed(6), jobB.updated);
  } finally { await web.close(); }
});

test('AC-5: without sync.json, revoked, off, the index off or the test runner without on: no request, no store call, nothing said', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const cases = {
      'no sync.json': await world({ web, paired: false }),
      revoked: await world({ web }),
      off: await world({ web, sync: 'off' }),
      'index off': await world({ web }),
      'test runner without on': await world({ web, sync: null }),
    };
    markRevoked(cases.revoked.m.env, web.url, WORKSPACE_ID);
    cases['index off'].t.env.EMINZO_INDEX_PATH = 'off';
    const before = v1(web).length;
    for (const [label, w] of Object.entries(cases)) {
      w.t.issue(5);
      const res = await w.t.job('new', '5');
      assert.equal(res.status, 0, `${label}: ${res.stderr}`);
      assert.match(res.stdout, /^\d+-/, label);
      assert.deepEqual(syncLines(res.stderr), [], `${label}: ${res.stderr}`);
      assert.doesNotMatch(res.stderr, /not paired/, label);
      assert.equal(w.storeCalls(), 0, `${label}: no call to the secure store`);
    }
    assert.equal(v1(web).length, before, 'no request to the web');

    const other = await fakeWeb({ repositories: ['acme/other'] });
    try {
      const w = await world({ web: other });
      w.t.issue(5);
      const res = await w.t.job('new', '5');
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(syncLines(res.stderr), [], res.stderr);
      assert.equal(other.to('/v1/sync/repositories').length, 1);
      assert.equal(batches(other).length, 0, 'a job of a repository that is not registered is not sent');
    } finally { await other.close(); }
  } finally { await web.close(); }
});

test('AC-6: a 401 marks the pairing revoked, one line asks for eminzo sync login, the exit is normal and the next save asks nothing', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  try {
    const w = await world({ web });
    web.state.credential = credentialFor(WORKSPACE_ID, 'X');
    w.t.issue(5);
    w.t.issue(6);
    const res = await w.t.job('new', '5');
    assert.equal(res.status, 0, res.stderr);
    const lines = syncLines(res.stderr);
    assert.equal(lines.length, 1, res.stderr);
    assert.match(lines[0], /eminzo sync login/);
    assert.ok(!res.stderr.includes(CREDENTIAL.split('.')[1]), 'never the credential');
    assert.equal(w.m.pairings().pairings[0].revoked, true);
    const requests = web.requests.length;
    const calls = w.storeCalls();
    const next = await w.t.job('new', '6');
    assert.equal(next.status, 0, next.stderr);
    assert.equal(next.stderr, '');
    assert.equal(web.requests.length, requests, 'no request after the revocation');
    assert.equal(w.storeCalls(), calls, 'the store is not asked either');
  } finally { await web.close(); }
});

test('AC-8: the save hook marks a job with the active workspace from its first save and never moves it; with the hook off no mark; same result as off', { skip }, async () => {
  const web = await fakeWeb({ repositories: [SLUG] });
  const other = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, repositories: [SLUG], slug: 'other' });
  try {
    const on = await world({ web });
    const off = await world({ web, sync: 'off' });
    const mark = (issue) => destinationsFor(on.m.index)?.get(REF(issue));
    // The hook marks only a repository the index already knows as registered there (kept from an earlier GET).
    recordShared(WORKSPACE_ID, SLUG, { state: 'registered', at: new Date().toISOString() }, on.m.index);
    const steps = async (w, after) => {
      const results = [];
      w.t.issue(5);
      const created = await w.t.job('new', '5');
      results.push([created.status, created.stdout]);
      const id = created.stdout.trim();
      await after?.('new', id);
      w.t.write(id, 'intake.md', INTAKE('ACCEPT'));
      const moved = await w.t.job(id, 'to', 'spec');
      results.push([moved.status, moved.stdout]);
      return { id, results };
    };

    const offRun = await steps(off);
    // The GET fails during the first save, so the attempt claims nothing: the mark can only come from the hook.
    web.on('GET /v1/sync/repositories', answer(503, { error: 'unavailable' }));
    const onRun = await steps(on, async (step) => {
      if (step !== 'new') return;
      web.reset('GET /v1/sync/repositories');
      assert.equal(mark(5), WORKSPACE_ID, 'marked with W1 at the first save');
      await pair(on.m, other, on.store); // W2 becomes the active workspace
      writeFileSync(on.fake.file, JSON.stringify(Object.fromEntries(on.store.map)));
      assert.equal(on.m.pairings().active.workspace_id, OTHER_WORKSPACE_ID);
    });
    assert.equal(mark(5), WORKSPACE_ID, 'the mark did not move after the second save with W2 active');
    assert.ok(!batches(other).some((b) => b.raw.includes(`#5@`)), 'job 5 never went to W2');

    on.t.env.EMINZO_SYNC_ON_SAVE = 'off';
    on.t.issue(7);
    const unmarked = await on.t.job('new', '7');
    assert.equal(unmarked.status, 0, unmarked.stderr);
    assert.equal(mark(7), undefined, 'the job saved with the hook off has no mark');

    assert.deepEqual(onRun.results, offRun.results, 'the same exit codes and stdout');
    // Each harness is its own git repository, so the guidance pin of `to spec` is a different commit in each.
    const pinless = (w, id) => normalized(w, id).replace(/"sha": "[0-9a-f]{40}"/g, '"sha": "<sha>"');
    assert.equal(pinless(on, onRun.id), pinless(off, offRun.id), 'the same job.json');
  } finally { await web.close(); await other.close(); }
});
