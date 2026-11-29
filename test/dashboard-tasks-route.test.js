// GET /tasks.json of the dashboard server: the cross-repository tasks of the product, computed per request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDashboardServer } from '../factory/lib/dashboard.js';
import { indexJob } from '../factory/lib/index-db.js';
import { crossRepoFixture } from './helpers/cross-repo-fixture.js';

async function ask(server, path, { method = 'GET', host, headers = {} } = {}) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: host ?? `127.0.0.1:${port}`, ...headers } }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('/tasks.json answers the cross-repository tasks, uncached, with an ETag', async () => {
  const { root, env } = crossRepoFixture();
  const make = () => createDashboardServer(join(root, 'factory'), { repoRoot: root, env });
  const res = await ask(make(), '/tasks.json?t=1');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(res.headers.etag, /^"[0-9a-f]{16}"$/);
  const body = JSON.parse(res.text);
  assert.equal(body.schema, 1);
  assert.equal(body.index.available, true);
  assert.deepEqual(body.tasks.map((t) => t.origin.issue), [3, 2, 1]);
  assert.ok(!res.text.includes('/Users/'), 'no local path');
});

test('the same answer to If-None-Match is a 304 without a body; a change is a new ETag', async () => {
  const { root, env, path } = crossRepoFixture();
  const make = () => createDashboardServer(join(root, 'factory'), { repoRoot: root, env });
  const first = await ask(make(), '/tasks.json');
  const same = await ask(make(), '/tasks.json', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(same.status, 304);
  assert.equal(same.text, '');
  indexJob({ root: '/w/web', config: { repo: 'https://github.com/Acme/Web' } }, { id: '010-new', issue: 10, title: 'N', stage: 'build', round: 1, started: 'x', updated: 'x', delegations: [{ repo: 'acme/api', issue: 1 }] }, { path });
  const changed = await ask(make(), '/tasks.json', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.etag, first.headers.etag);
});

test('an unreadable index is an answer, not an error; HEAD has no body; the method and host rules hold', async () => {
  const { root } = crossRepoFixture();
  const make = (env) => createDashboardServer(join(root, 'factory'), { repoRoot: root, env });
  const none = JSON.parse((await ask(make({ EMINZO_INDEX_PATH: join(mkdtempSync(join(tmpdir(), 't-')), 'nope.sqlite') }), '/tasks.json')).text);
  assert.deepEqual([none.index, none.tasks], [{ available: false, reason: 'missing' }, []]);
  const off = make({ EMINZO_INDEX_PATH: 'off' });
  assert.equal((await ask(off, '/tasks.json', { method: 'POST' })).status, 405);
  assert.equal((await ask(make({ EMINZO_INDEX_PATH: 'off' }), '/tasks.json', { host: 'evil.example' })).status, 403);
  const head = await ask(make({ EMINZO_INDEX_PATH: 'off' }), '/tasks.json', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('without a repository it is just a missing file; a broken config answers 500 as JSON', async () => {
  const { root } = crossRepoFixture();
  assert.equal((await ask(createDashboardServer(join(root, 'factory')), '/tasks.json')).status, 404);
  const broken = mkdtempSync(join(tmpdir(), 'broken-'));
  mkdirSync(join(broken, 'factory'));
  writeFileSync(join(broken, 'factory/config.json'), '{ nope');
  const res = await ask(createDashboardServer(broken, { repoRoot: broken, env: { EMINZO_INDEX_PATH: 'off' } }), '/tasks.json');
  assert.equal(res.status, 500);
  assert.equal(typeof JSON.parse(res.text).error, 'string');
});
