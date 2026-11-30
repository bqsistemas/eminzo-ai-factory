// GET /product.json of the dashboard server: the product view of the repository, computed per request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDashboardServer } from '../factory/lib/dashboard.js';
import { indexJob } from '../factory/lib/index-db.js';

const temp = () => mkdtempSync(join(tmpdir(), 'dash-product-'));

function repoFixture() {
  const root = temp();
  mkdirSync(join(root, 'factory'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'https://github.com/Acme/Web' }));
  return root;
}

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

const job = { id: '001-a', issue: 1, title: 'A', stage: 'build', round: 1, started: 'x', updated: 'x' };

test('/product.json answers the product jobs, uncached, per request', async () => {
  const root = repoFixture();
  const path = join(temp(), 'index.sqlite');
  indexJob({ root, config: { repo: 'https://github.com/Acme/Web' } }, job, { path });
  const make = () => createDashboardServer(join(root, 'factory'), { repoRoot: root, env: { EMINZO_INDEX_PATH: path } });
  const res = await ask(make(), '/product.json?t=1');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  const body = JSON.parse(res.text);
  assert.equal(body.schema, 1);
  assert.equal(body.index.available, true);
  assert.deepEqual(body.jobs.map((j) => [j.repository, j.id]), [['acme/web', '001-a']]);
  // a new job shows on the next request, without restarting the server
  indexJob({ root, config: { repo: 'https://github.com/Acme/Web' } }, { ...job, id: '002-b' }, { path });
  assert.equal(JSON.parse((await ask(make(), '/product.json')).text).jobs.length, 2);
});

test('/product.json says the index is unavailable instead of failing', async () => {
  const root = repoFixture();
  const server = createDashboardServer(join(root, 'factory'), { repoRoot: root, env: { EMINZO_INDEX_PATH: join(temp(), 'nope.sqlite') } });
  const body = JSON.parse((await ask(server, '/product.json')).text);
  assert.deepEqual(body.index, { available: false, reason: 'missing', change_counter: null });
});

test('/product.json keeps the method and host rules, and HEAD has no body', async () => {
  const root = repoFixture();
  const make = () => createDashboardServer(join(root, 'factory'), { repoRoot: root, env: { EMINZO_INDEX_PATH: 'off' } });
  assert.equal((await ask(make(), '/product.json', { method: 'POST' })).status, 405);
  assert.equal((await ask(make(), '/product.json', { host: 'evil.example' })).status, 403);
  const head = await ask(make(), '/product.json', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
});

test('without a repository it is just a missing file, and a broken config answers 500 as JSON', async () => {
  const root = repoFixture();
  assert.equal((await ask(createDashboardServer(join(root, 'factory')), '/product.json')).status, 404);
  const broken = temp();
  const res = await ask(createDashboardServer(broken, { repoRoot: broken, env: { EMINZO_INDEX_PATH: 'off' } }), '/product.json');
  assert.equal(res.status, 500);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(typeof JSON.parse(res.text).error, 'string');
});

test('/product.json carries an ETag: the same answer to If-None-Match is a 304 without a body, a changed one is not', async () => {
  const root = repoFixture();
  const path = join(temp(), 'index.sqlite');
  const ctx = { root, config: { repo: 'https://github.com/Acme/Web' } };
  indexJob(ctx, job, { path });
  const make = () => createDashboardServer(join(root, 'factory'), { repoRoot: root, env: { EMINZO_INDEX_PATH: path } });
  const first = await ask(make(), '/product.json');
  const etag = first.headers.etag;
  assert.match(etag, /^"[0-9a-f]{16}"$/);
  const same = await ask(make(), '/product.json', { headers: { 'If-None-Match': etag } });
  assert.equal(same.status, 304);
  assert.equal(same.text, '');
  indexJob(ctx, { ...job, id: '002-b' }, { path });
  const changed = await ask(make(), '/product.json', { headers: { 'If-None-Match': etag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.etag, etag);
});
