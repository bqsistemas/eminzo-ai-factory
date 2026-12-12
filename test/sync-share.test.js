// `eminzo sync share [--off] <owner/name>...`: asking for (or sharing) repositories with the paired workspace, with the
// simulated web of test/helpers/fake-web.js and a checkout whose base branch is a local `origin/main` ref (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { repoStatesFor } from '../factory/lib/index-db.js';
import { markRevoked } from '../factory/lib/sync-local.js';
import { syncOnSave } from '../factory/lib/sync-on-save.js';
import {
  OTHER_WORKSPACE_ID, WORKSPACE_ID, answer, credentialFor, fakeWeb, machine, memoryStore, pair, runSync,
} from './helpers/fake-web.js';

const T = (m) => `2026-12-08T21:${String(m).padStart(2, '0')}:00.000Z`;
const REQUESTS = '/v1/sync/repository-requests';
const asks = (web) => web.to(REQUESTS);

const git = (dir, ...args) => {
  const res = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout;
};

/** The checkout of `slug` that machine().add uses, as a git repository. */
const checkoutOf = (m, slug) => join(m.dir, 'checkouts', slug.replace('/', '__'));

/** Commits factory/config.json with `related` (`owner/name` list) and points refs/remotes/origin/main at it. */
function commitBase(dir, slug, related) {
  mkdirSync(join(dir, 'factory'), { recursive: true });
  const config = {
    repo: `https://github.com/${slug}`, base: 'origin/main',
    related_repos: related.map((repo) => ({ repo, description: `The ${repo} service, private notes` })),
  };
  writeFileSync(join(dir, 'factory/config.json'), `${JSON.stringify(config, null, 2)}\n`);
  git(dir, 'add', 'factory/config.json');
  git(dir, 'commit', '-q', '-m', 'config');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return config;
}

/** A machine with one job of `slug` whose checkout is a git repository with `related` on origin/main. */
function withCheckout(slug, related) {
  const m = machine();
  m.add(slug, { id: '001-job', issue: 1, updated: T(1) });
  const dir = checkoutOf(m, slug);
  spawnSync('git', ['init', '-q', dir]);
  commitBase(dir, slug, related);
  return { m, dir };
}

const parse = (res) => {
  assert.doesNotThrow(() => JSON.parse(res.out), res.out);
  return JSON.parse(res.out);
};

test('AC-1: share sends one request per repository with only the repository, never related_repos', async () => {
  const web = await fakeWeb({ role: 'member' });
  try {
    const { m, dir } = withCheckout('acme/app', ['Acme/API', 'acme/web', 'acme/api', 'acme/app']);
    // The working tree and config.local.json say other things: neither is read.
    writeFileSync(join(dir, 'factory/config.json'), JSON.stringify({
      repo: 'https://github.com/acme/app', base: 'origin/main',
      related_repos: [{ repo: 'acme/uncommitted', description: 'not committed' }],
    }));
    writeFileSync(join(dir, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/local': { path: '/tmp/acme-local' } } }));
    const store = memoryStore();
    await pair(m, web, store);
    const credential = credentialFor(WORKSPACE_ID);

    const first = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(first.code, 0, first.err);
    assert.equal(asks(web).length, 1);
    const [req] = asks(web);
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, `Bearer ${credential}`);
    assert.deepEqual(Object.keys(req.body), ['repository']);
    assert.equal(req.body.repository, 'acme/app');
    assert.ok(!('related' in req.body), 'related_repos is local only: the web groups repositories itself');
    for (const word of ['acme/api', 'acme/web', 'description', 'private notes', 'uncommitted', 'acme/local', dir, m.dir, 'github.com', '127.0.0.1', credential.split('.')[1]]) {
      assert.ok(!req.raw.includes(word), `the body has no ${word}`);
    }
    const out = parse(first);
    assert.equal(out.paired, true);
    assert.equal(out.error, null);
    assert.deepEqual(out.workspace, { id: WORKSPACE_ID, slug: null }, 'the slug is the one kept from the last read of the web: none yet');
    assert.equal(out.results.length, 1);
    assert.deepEqual(out.results[0], {
      repo: 'acme/app', switch: 'on', status: 'pending', error: null, related: null, product: null, stays: [], suggestions: 0,
    });
    assert.ok(!first.out.includes(credential) && !first.err.includes(credential));

    const again = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(again.code, 0, again.err);
    assert.equal(parse(again).results[0].status, 'pending', 'a member with a request already waiting: 200 pending');

    web.state.role = 'owner';
    assert.equal((await runSync(['status'], m, { store })).code, 0);
    const owner = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(owner.code, 0, owner.err);
    assert.deepEqual(parse(owner).workspace, { id: WORKSPACE_ID, slug: 'acme' });
    assert.equal(parse(owner).results[0].status, 'registered');
    assert.deepEqual(parse(owner).results[0].product, { id: '5f0c2a8e-1b2c-4d3e-8f9a-0b1c2d3e4f5a', name: 'App' });

    const known = await runSync(['share', 'ACME/App'], m, { store });
    assert.equal(known.code, 0, known.err);
    assert.equal(parse(known).results[0].status, 'already_registered');
    assert.equal(asks(web).length, 4, 'share always asks');
    assert.equal(asks(web).at(-1).body.repository, 'acme/app');

    // Text from the web is printed without control characters.
    web.on(`POST ${REQUESTS}`, answer(201, {
      status: 'registered', product: { id: 'p-1', name: 'Ac\u001b[31mme\u0007' },
      stays: [{ owner: 'acme', name: 'web', product_name: 'Other\u001b]0;x' }], suggestions: 2,
    }));
    const odd = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(odd.code, 0, odd.err);
    assert.ok(!/\p{Cc}/u.test(odd.out.replace(/\n/g, '')), JSON.stringify(odd.out));
    const result = parse(odd).results[0];
    assert.equal(result.product.name, 'Ac[31mme');
    assert.deepEqual(result.stays, [{ owner: 'acme', name: 'web', product_name: 'Other]0;x' }]);
    assert.equal(result.suggestions, 2);
  } finally { await web.close(); }
});

test('AC-1: a checkout without a readable base branch asks the same way: only the repository, related null', async () => {
  const web = await fakeWeb({ role: 'owner' });
  try {
    const m = machine();
    m.add('acme/plain', { id: '001-job', issue: 1, updated: T(1) }); // a checkout that is not a git repository
    const store = memoryStore();
    await pair(m, web, store);
    const res = await runSync(['share', 'acme/plain', 'acme/nowhere'], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(asks(web).map((r) => Object.keys(r.body)), [['repository'], ['repository']]);
    assert.deepEqual(parse(res).results.map((r) => [r.repo, r.status, r.related]), [['acme/plain', 'registered', null], ['acme/nowhere', 'registered', null]]);

    // A base file whose repo is another repository is not used either.
    const { m: other, dir } = withCheckout('acme/app', ['acme/api']);
    commitBase(dir, 'acme/elsewhere', ['acme/api']);
    await pair(other, web, store);
    const wrong = await runSync(['share', 'acme/app'], other, { store });
    assert.equal(wrong.code, 0, wrong.err);
    assert.deepEqual(Object.keys(asks(web).at(-1).body), ['repository']);
  } finally { await web.close(); }
});

test('AC-2: not paired, every pairing revoked or two active pairings: no request, the output says why, exit 1', async () => {
  const web = await fakeWeb({ role: 'owner' });
  const other = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, role: 'owner' });
  try {
    const lonely = machine();
    lonely.setUrl(web.url);
    const none = await runSync(['share', 'acme/app'], lonely, { store: memoryStore() });
    assert.equal(none.code, 1);
    assert.deepEqual(parse(none), { paired: false, error: 'not_paired', workspace: null, results: [] });
    assert.match(none.err, /not paired/);
    assert.equal(web.requests.length, 0);

    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    const before = web.requests.length;
    markRevoked(m.env, web.url, WORKSPACE_ID);
    const revoked = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(revoked.code, 1);
    assert.deepEqual(parse(revoked), { paired: false, error: 'not_paired', workspace: null, results: [] });
    assert.match(revoked.err, /revoked/);
    const off = await runSync(['share', '--off', 'acme/app'], m, { store });
    assert.equal(off.code, 1, '--off needs a pairing too');
    assert.equal(web.requests.length, before);

    const two = machine();
    await pair(two, web, store);
    await pair(two, other, store);
    const counts = [web.requests.length, other.requests.length];
    // The last login is the active workspace: share works with it. Without an active one it refuses.
    const file = join(two.home, '.eminzo/sync.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    delete data.active;
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    const several = await runSync(['share', 'acme/app'], two, { store });
    assert.equal(several.code, 1);
    assert.deepEqual(parse(several), { paired: true, error: 'several_pairings', workspace: null, results: [] });
    assert.match(several.err, /several workspaces and none is active/);
    assert.match(several.err, /eminzo sync use <workspace>/);
    assert.deepEqual([web.requests.length, other.requests.length], counts);
  } finally { await web.close(); await other.close(); }
});

test('AC-2: a 409 is not_now and the next repository is still asked; a 403 is forbidden; a 401 revokes and skips the rest', async () => {
  const web = await fakeWeb({ role: 'member' });
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    const credential = credentialFor(WORKSPACE_ID);

    web.on(`POST ${REQUESTS}`, (req) => (req.body.repository === 'acme/one' ? answer(409, { error: 'conflict' }) : null));
    const conflict = await runSync(['share', 'acme/one', 'acme/two'], m, { store });
    assert.equal(conflict.code, 1);
    assert.deepEqual(parse(conflict).results.map((r) => [r.repo, r.status, r.error]), [['acme/one', 'not_now', 'conflict'], ['acme/two', 'pending', null]]);
    assert.equal(asks(web).length, 2);
    assert.match(conflict.err, /acme\/one/);

    web.on(`POST ${REQUESTS}`, answer(403, { error: 'forbidden' }));
    const viewer = await runSync(['share', 'acme/one'], m, { store });
    assert.equal(viewer.code, 1);
    assert.deepEqual(parse(viewer).results.map((r) => [r.status, r.error]), [['forbidden', 'forbidden']]);

    web.on(`POST ${REQUESTS}`, answer(400, { error: 'bad_request' }));
    const bad = await runSync(['share', 'acme/one'], m, { store });
    assert.equal(bad.code, 1);
    assert.equal(parse(bad).results[0].status, 'failed');

    web.on(`POST ${REQUESTS}`, answer(401, { error: 'unauthorized' }));
    const before = asks(web).length;
    const gone = await runSync(['share', 'acme/one', 'acme/two'], m, { store });
    assert.equal(gone.code, 1);
    assert.deepEqual(parse(gone).results.map((r) => [r.repo, r.status]), [['acme/one', 'revoked'], ['acme/two', 'skipped']]);
    assert.equal(asks(web).length, before + 1, 'the skipped repository is not asked');
    assert.equal(m.pairings().pairings[0].revoked, true);
    assert.match(gone.err, /eminzo sync login/);
    for (const res of [conflict, viewer, bad, gone]) assert.ok(!res.out.includes(credential) && !res.err.includes(credential));
  } finally { await web.close(); }
});

test('AC-2: wrong use of share exits 2 and asks nothing', async () => {
  const web = await fakeWeb();
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    const before = web.requests.length;
    for (const args of [['share'], ['share', '--off'], ['share', 'not a slug'], ['share', 'acme/app', '--wat'], ['share', 'a/b/c'], ['share', '--off', '--off', 'acme/app']]) {
      const res = await runSync(args, m, { store });
      assert.equal(res.code, 2, args.join(' '));
      assert.match(res.message, /share \[--off\] <owner\/name>/, args.join(' '));
    }
    assert.equal(web.requests.length, before);
  } finally { await web.close(); }
});

test('AC-7: a change of related_repos on origin/main sends nothing: eminzo sync never resends related', async () => {
  const web = await fakeWeb({ role: 'owner' });
  try {
    const { m, dir } = withCheckout('acme/app', ['acme/api']);
    const store = memoryStore();
    await pair(m, web, store);
    const shared = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(shared.code, 0, shared.err);
    assert.deepEqual(asks(web)[0].body, { repository: 'acme/app' });

    const same = await runSync([], m, { store });
    assert.equal(same.code, 0, same.err);
    assert.equal(asks(web).length, 1, 'nothing changed: no request');

    commitBase(dir, 'acme/app', ['acme/web', 'acme/api']);
    const changed = await runSync([], m, { store });
    assert.equal(changed.code, 0, changed.err);
    assert.equal(asks(web).length, 1, 'related_repos changed on the base branch: still no request');

    commitBase(dir, 'acme/app', ['acme/docs']);
    m.add('acme/app', { id: '002-job', issue: 2, updated: T(2) });
    let err = '';
    const hook = await syncOnSave({ env: m.env, store, err: (t) => { err += t; } });
    assert.equal(hook.sent, 1, err);
    assert.equal(asks(web).length, 1, 'the save hook never asks');

    // A web that would fail the requests is not even asked: the run does not fail because of related_repos.
    web.on(`POST ${REQUESTS}`, answer(503, { error: 'unavailable' }));
    commitBase(dir, 'acme/app', []);
    const quiet = await runSync([], m, { store });
    assert.equal(quiet.code, 0, quiet.err);
    assert.equal(asks(web).length, 1);

    // share asked again carries no related either, whatever the base branch lists now.
    web.reset(`POST ${REQUESTS}`);
    commitBase(dir, 'acme/app', ['acme/web']);
    assert.equal((await runSync(['share', 'acme/app'], m, { store })).code, 0);
    assert.deepEqual(asks(web).at(-1).body, { repository: 'acme/app' });
  } finally { await web.close(); }
});

test('with several pairings, share asks the active workspace only and the JSON names it', async () => {
  const web = await fakeWeb({ role: 'member' });
  const other = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, role: 'member' });
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    await pair(m, other, store); // the last login is the active one
    const res = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.equal(parse(res).error, null);
    assert.equal(parse(res).workspace.id, OTHER_WORKSPACE_ID);
    assert.equal(asks(other).length, 1);
    assert.equal(asks(web).length, 0);
    const kept = repoStatesFor(OTHER_WORKSPACE_ID, m.index)?.get('acme/app');
    assert.equal(kept?.switch, 'on', 'the switch lands under the active workspace');
    assert.equal(kept?.state, 'pending', 'so does the shared state');
    assert.equal(repoStatesFor(WORKSPACE_ID, m.index)?.get('acme/app'), undefined, 'nothing under the other workspace');

    assert.equal((await runSync(['use', WORKSPACE_ID], m)).code, 0);
    const back = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(back.code, 0, back.err);
    assert.equal(parse(back).workspace.id, WORKSPACE_ID);
    assert.equal(asks(web).length, 1);
    assert.equal(asks(other).length, 1);
  } finally { await web.close(); await other.close(); }
});

const dropActive = (m) => {
  const file = join(m.home, '.eminzo/sync.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  delete data.active;
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

test('active names a revoked pairing and one other is live: share falls back to the single live pairing', async () => {
  const web = await fakeWeb({ role: 'member' });
  const other = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, role: 'member' });
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    await pair(m, other, store); // active
    markRevoked(m.env, other.url, OTHER_WORKSPACE_ID);
    const res = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(res.code, 0, res.err);
    assert.equal(parse(res).workspace.id, WORKSPACE_ID);
    assert.equal(asks(web).length, 1);
    assert.equal(asks(other).length, 0);
  } finally { await web.close(); await other.close(); }
});

test('active names a revoked pairing and two others are live: several_pairings, and the line says the active one was revoked', async () => {
  const a = await fakeWeb({ role: 'member' });
  const b = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, role: 'member' });
  const c = await fakeWeb({ workspaceId: '9a8b7c6d-2222-4a2b-8c3d-1e2f3a4b5c6d', role: 'member' });
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, a, store);
    await pair(m, b, store);
    await pair(m, c, store); // active
    markRevoked(m.env, c.url, '9a8b7c6d-2222-4a2b-8c3d-1e2f3a4b5c6d');
    const res = await runSync(['share', 'acme/app'], m, { store });
    assert.equal(res.code, 1);
    assert.deepEqual(parse(res), { paired: true, error: 'several_pairings', workspace: null, results: [] });
    assert.match(res.err, /active workspace's pairing was revoked/);
    assert.match(res.err, /eminzo sync use <workspace>/);
    assert.equal(asks(a).length + asks(b).length + asks(c).length, 0);
  } finally { await a.close(); await b.close(); await c.close(); }
});

test('share --off with several pairings and none active is refused too, and switches nothing', async () => {
  const web = await fakeWeb({ role: 'member' });
  const other = await fakeWeb({ workspaceId: OTHER_WORKSPACE_ID, role: 'member' });
  try {
    const m = machine();
    const store = memoryStore();
    await pair(m, web, store);
    await pair(m, other, store);
    dropActive(m);
    const res = await runSync(['share', '--off', 'acme/app'], m, { store });
    assert.equal(res.code, 1);
    assert.deepEqual(parse(res), { paired: true, error: 'several_pairings', workspace: null, results: [] });
    for (const w of [WORKSPACE_ID, OTHER_WORKSPACE_ID]) assert.equal(repoStatesFor(w, m.index)?.get('acme/app')?.switch ?? null, null);
  } finally { await web.close(); await other.close(); }
});
