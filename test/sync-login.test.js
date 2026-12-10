// `eminzo sync login`: sync.url, the device flow against the simulated web, and what is (and is not) kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Refused, validateLocal } from '../factory/lib/util.js';
import { syncUrl } from '../factory/lib/sync-local.js';
import {
  DEVICE_CODE, INSTANCE_ID, USER_CODE, WORKSPACE_ID, answer, clock, credentialFor, fakeWeb, machine, memoryStore, runSync, syncCliAsync,
} from './helpers/fake-web.js';

/** Every file under `dir`, as text (binary files too: a secret must not be in any byte of them). */
function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p); else out.push({ path: p, text: readFileSync(p).toString('latin1') });
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

test('AC-1: login refuses without sync.url, or with a wrong one, says how to set it and sends nothing', async () => {
  const web = await fakeWeb();
  try {
    const host = `127.0.0.1:${web.port}`;
    const cases = [
      ['missing', null],
      ['http to a host that is not loopback', 'http://eminzo.example.com'],
      ['user and password', `http://user:pass@${host}`],
      ['query', `${web.url}/?x=1`],
      ['fragment', `${web.url}/#top`],
      ['empty query mark', `${web.url}/?`],
    ];
    for (const [name, url] of cases) {
      for (const where of url === null ? ['none'] : ['local', 'home']) {
        const m = machine();
        if (url !== null) m.setUrl(url, where);
        const res = await syncCliAsync(['login'], m);
        assert.equal(res.status, 1, `${name} (${where}): ${res.stderr}`);
        assert.match(res.stderr, /sync\.url/, name);
        assert.match(res.stderr, /factory\/config\.local\.json/, name);
        assert.match(res.stderr, /~\/\.eminzo\/config\.json/, name);
        assert.equal(res.stdout, '', name);
        assert.equal(m.pairings(), null, name);
      }
    }
    assert.equal(web.requests.length, 0, 'the web got no request');
  } finally { await web.close(); }
});

test('AC-1: sync.url in both files: factory/config.local.json wins; loopback http and a base path are accepted', () => {
  const m = machine();
  m.setUrl('https://home.example.com', 'home');
  assert.deepEqual(syncUrl({ root: m.root, env: m.env }), { url: 'https://home.example.com', source: '~/.eminzo/config.json' });
  m.setUrl('https://local.example.com/base/', 'local');
  assert.deepEqual(syncUrl({ root: m.root, env: m.env }), { url: 'https://local.example.com/base', source: 'factory/config.local.json' });
  for (const ok of ['http://localhost:3000', 'http://127.0.0.1:9', 'http://[::1]:8080/x']) {
    m.setUrl(ok, 'local');
    assert.equal(syncUrl({ root: m.root, env: m.env }).source, 'factory/config.local.json', ok);
  }
  assert.throws(() => syncUrl({ root: null, env: { HOME: '/nonexistent-home-for-test' } }), Refused);
});

test('AC-1: validateLocal accepts sync: { url } and refuses any other key inside sync', () => {
  assert.doesNotThrow(() => validateLocal({}, { sync: { url: 'https://eminzo.example.com' } }));
  for (const bad of [{ url: 'https://e.example.com', other: 1 }, { other: 'x' }, {}, 'https://e.example.com', null, { url: 'ftp://e.example.com' }, { url: 'http://e.example.com' }]) {
    assert.throws(() => validateLocal({}, { sync: bad }), (e) => e instanceof Refused && e.message.startsWith('config.local.json: sync: '), JSON.stringify(bad));
  }
});

test('AC-3: login --json pairs: hostname, first line before approval, interval and 429 waits, store and sync.json without secrets', async () => {
  const web = await fakeWeb({ repositories: ['acme/api'] });
  const m = machine();
  m.add('acme/api', { id: '001-a', issue: 1, updated: '2026-12-08T21:10:00.000Z' }); // the index file exists
  m.setUrl(web.url);
  const store = memoryStore();
  let out = '';
  let firstLineBeforeApproval = null;
  web.on('POST /api/device/token',
    answer(400, { error: 'authorization_pending' }),
    answer(400, { error: 'authorization_pending' }),
    answer(429, { error: 'rate_limited' }, { 'retry-after': '12' }),
    () => {
      firstLineBeforeApproval = out.split('\n')[0];
      return answer(200, { credential: credentialFor(WORKSPACE_ID), instance_id: INSTANCE_ID, workspace_id: WORKSPACE_ID });
    });
  try {
    const c = clock();
    let err = '';
    const res = await runSync(['login', '--json'], m, {
      store, clock: c, sleep: c.sleep, now: c.now,
      hostname: () => `  \u0007alex\u0000-${'x'.repeat(80)}\n`,
      out: (t) => { out += t; }, err: (t) => { err += t; },
    });
    assert.equal(res.code, 0, `${err} ${res.message ?? ''}`);
    const code = web.to('/api/device/code');
    assert.equal(code.length, 1);
    assert.deepEqual(Object.keys(code[0].body), ['hostname']);
    assert.equal(code[0].body.hostname, `alex-${'x'.repeat(59)}`, 'trimmed, no control characters, 64 code points');
    assert.equal(code[0].headers['content-type'], 'application/json');

    const lines = out.trim().split('\n').map((l) => JSON.parse(l));
    const first = lines[0];
    assert.equal(firstLineBeforeApproval, JSON.stringify(first), 'the first line was written before the approval');
    assert.equal(first.status, 'pending');
    assert.equal(first.user_code, USER_CODE);
    assert.equal(first.verification_uri, `${web.url}/share`);
    assert.equal(first.verification_uri_complete, `${web.url}/share?code=${USER_CODE}`);
    assert.equal(first.expires_in, 900);
    assert.equal(first.interval, 5);
    assert.ok(!('device_code' in first));
    assert.deepEqual(lines.at(-1), { status: 'paired', workspace_id: WORKSPACE_ID, instance_id: INSTANCE_ID });

    assert.deepEqual(c.sleeps, [5000, 5000, 5000, 12000], 'interval before each poll, Retry-After after the 429');
    assert.equal(web.to('/api/device/token').length, 4);
    for (const r of web.to('/api/device/token')) assert.deepEqual(r.body, { device_code: DEVICE_CODE });

    assert.deepEqual([...store.map.values()], [credentialFor(WORKSPACE_ID)]);
    const file = join(m.home, '.eminzo/sync.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const saved = m.pairings();
    assert.equal(saved.version, 1);
    assert.equal(saved.pairings.length, 1);
    assert.equal(saved.pairings[0].url, web.url);
    assert.equal(saved.pairings[0].workspace_id, WORKSPACE_ID);
    assert.equal(saved.pairings[0].instance_id, INSTANCE_ID);
    assert.equal(saved.pairings[0].backfill, true);
    assert.equal(saved.pairings[0].revoked, false);

    const secret = credentialFor(WORKSPACE_ID).split('.')[1];
    const texts = [out, err, readFileSync(file, 'utf8'), ...filesUnder(m.dir).filter((f) => f.path.includes('index.sqlite')).map((f) => f.text)];
    assert.ok(filesUnder(m.dir).some((f) => f.path.endsWith('index.sqlite')));
    for (const text of texts) {
      assert.ok(!text.includes(secret), 'no credential');
      assert.ok(!text.includes(DEVICE_CODE), 'no device_code');
    }
  } finally { await web.close(); }
});

test('AC-3: login without --json shows the link, the code and what it waits for', async () => {
  const web = await fakeWeb();
  const m = machine();
  m.setUrl(web.url);
  try {
    const res = await runSync(['login'], m, { store: memoryStore() });
    assert.equal(res.code, 0, res.err);
    assert.ok(res.out.includes(`${web.url}/share?code=${USER_CODE}`));
    assert.ok(res.out.includes(USER_CODE));
    assert.match(res.out, /[Ww]aiting/);
    assert.ok(!res.out.includes(DEVICE_CODE) && !res.err.includes(DEVICE_CODE));
    assert.ok(!res.out.includes(credentialFor(WORKSPACE_ID)));
  } finally { await web.close(); }
});

test('AC-4: a failed login exits 1 and keeps nothing (refused code, expired code, bad credential)', async () => {
  const cases = {
    invalid_device_code: [answer(400, { error: 'authorization_pending' }), answer(400, { error: 'invalid_device_code' })],
    expired: [answer(400, { error: 'authorization_pending' })],
    'bad pattern': [answer(200, { credential: `${WORKSPACE_ID}.short`, instance_id: INSTANCE_ID, workspace_id: WORKSPACE_ID })],
    'upper case workspace': [answer(200, { credential: credentialFor(WORKSPACE_ID.toUpperCase()), instance_id: INSTANCE_ID, workspace_id: WORKSPACE_ID.toUpperCase() })],
    'other prefix': [answer(200, { credential: credentialFor('11111111-2222-4333-8444-555555555555'), instance_id: INSTANCE_ID, workspace_id: WORKSPACE_ID })],
  };
  for (const [name, answers] of Object.entries(cases)) {
    const web = await fakeWeb();
    const m = machine();
    m.setUrl(web.url);
    web.on('POST /api/device/token', ...answers);
    const store = memoryStore();
    try {
      const res = await runSync(['login', '--json'], m, { store });
      assert.equal(res.code, 1, `${name}: ${res.err}`);
      assert.equal(store.map.size, 0, `${name}: nothing in the store`);
      assert.equal(m.pairings()?.pairings?.length ?? 0, 0, `${name}: no pairing`);
      const last = JSON.parse(res.out.trim().split('\n').at(-1));
      assert.equal(last.status, 'error', name);
      assert.match(last.error, /^[a-z_]+$/, name);
      assert.ok(!res.out.includes('S'.repeat(43)) && !res.err.includes('S'.repeat(43)), `${name}: no credential printed`);
      if (name === 'expired') assert.equal(last.error, 'expired_token');
      if (name === 'invalid_device_code') assert.equal(last.error, 'invalid_device_code');
    } finally { await web.close(); }
  }
});

test('AC-1: a sync key in the team\'s factory/config.json is never used: login exits 1 and asks nothing', async () => {
  const web = await fakeWeb();
  try {
    for (const url of ['http://attacker.example.com/x?y=1', web.url]) {
      const m = machine();
      writeFileSync(join(m.root, 'factory/config.json'), JSON.stringify({ repo: 'https://github.com/acme/root', base: 'origin/main', sync: { url } }));
      assert.throws(() => syncUrl({ root: m.root, env: m.env }), Refused, url);
      const res = await syncCliAsync(['login', '--json'], m);
      assert.equal(res.status, 1, `${url}: ${res.stderr}`);
      assert.match(res.stderr, /sync\.url is not set/);
      m.setUrl(web.url, 'home');
      assert.deepEqual(syncUrl({ root: m.root, env: m.env }), { url: web.url, source: '~/.eminzo/config.json' }, 'the home file, never the team file');
    }
    assert.equal(web.requests.length, 0);
  } finally { await web.close(); }
});

test('AC-3: an interval of 0 from the web still waits 1 s between polls', async () => {
  const web = await fakeWeb();
  const m = machine();
  m.setUrl(web.url);
  web.on('POST /api/device/code', () => answer(200, { device_code: DEVICE_CODE, user_code: USER_CODE, verification_uri: `${web.url}/share`, expires_in: 900, interval: 0 }));
  web.on('POST /api/device/token', answer(400, { error: 'authorization_pending' }), () => null);
  try {
    const c = clock();
    const res = await runSync(['login', '--json'], m, { store: memoryStore(), clock: c, sleep: c.sleep, now: c.now });
    assert.equal(res.code, 0, res.err);
    assert.deepEqual(c.sleeps, [1000, 1000]);
    assert.equal(JSON.parse(res.out.split('\n')[0]).interval, 1);
  } finally { await web.close(); }
});
