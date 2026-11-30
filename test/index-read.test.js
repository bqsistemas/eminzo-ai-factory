// The read-only reader of the local job index (factory/lib/index-read.js): it never creates, migrates or drops anything.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

import { SCHEMA_VERSION, indexJob } from '../factory/lib/index-db.js';
import { readIndex } from '../factory/lib/index-read.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const temp = () => mkdtempSync(join(tmpdir(), 'eminzo-index-read-'));
const ctx = { root: '/work/web', config: { repo: 'https://github.com/Acme/Web' } };
const job = { id: '007-x', issue: 7, stage: 'build', round: 1, started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' };

describe('readIndex', () => {
  test('a missing file is unavailable and is NOT created, nor its folder', () => {
    const dir = join(temp(), 'nested');
    const path = join(dir, 'index.sqlite');
    assert.deepEqual(readIndex(path, () => 1), { available: false, reason: 'missing' });
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(dir), false);
  });

  test('a path that is off is unavailable', () => {
    assert.deepEqual(readIndex(null, () => 1), { available: false, reason: 'off' });
  });

  test('a current index gives the value of fn and the change counter', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, job, { path });
    const found = readIndex(path, (db) => db.prepare('SELECT job_key FROM job').all().map((r) => r.job_key));
    assert.deepEqual(found, { available: true, change_counter: 1, value: ['007-x'] });
  });

  test('reading never writes: the files do not change and the connection cannot write', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, job, { path });
    const dir = join(path, '..');
    const before = readdirSync(dir).sort();
    const found = readIndex(path, (db) => db.exec('DELETE FROM job'));
    assert.equal(found.available, false);
    assert.equal(found.reason, 'error');
    assert.deepEqual(readdirSync(dir).filter((f) => !/-(wal|shm)$/.test(f)).sort(), before.filter((f) => !/-(wal|shm)$/.test(f)));
    assert.equal(readIndex(path, (db) => db.prepare('SELECT COUNT(*) AS n FROM job').get().n).value, 1);
  });

  test('a different schema version is unavailable and left untouched (older or newer)', () => {
    for (const version of [SCHEMA_VERSION - 1, SCHEMA_VERSION + 1]) {
      const path = join(temp(), 'index.sqlite');
      indexJob(ctx, job, { path });
      const raw = new DatabaseSync(path);
      raw.exec(`UPDATE meta SET value = '${version}' WHERE key = 'schema_version'`);
      raw.close();
      assert.deepEqual(readIndex(path, () => 1), { available: false, reason: 'schema' });
      const check = new DatabaseSync(path);
      assert.equal(check.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, String(version));
      assert.equal(check.prepare('SELECT COUNT(*) AS n FROM job').get().n, 1, 'nothing dropped');
      check.close();
    }
  });

  test('a file that is not an index (no meta table) is unavailable as a schema problem', () => {
    const path = join(temp(), 'other.sqlite');
    const raw = new DatabaseSync(path);
    raw.exec('CREATE TABLE notes (id INTEGER)');
    raw.close();
    assert.deepEqual(readIndex(path, () => 1), { available: false, reason: 'schema' });
  });

  test('without node:sqlite it is unavailable and touches nothing', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, job, { path });
    const found = readIndex(path, () => 1, { loadSqlite: () => { throw new Error('no sqlite'); } });
    assert.deepEqual(found, { available: false, reason: 'no-sqlite' });
  });
});

describe('readIndex does not wait on a busy index', () => {
  test('a write-locked index reports busy quickly instead of waiting five seconds', () => {
    const path = join(temp(), 'index.sqlite');
    indexJob(ctx, job, { path });
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA journal_mode = DELETE'); // a rollback-journal writer blocks readers while it holds the lock
    raw.exec('BEGIN EXCLUSIVE');
    const started = Date.now();
    try {
      const found = readIndex(path, (db) => db.prepare('SELECT COUNT(*) AS n FROM job').get().n);
      assert.equal(found.available, false);
      assert.equal(found.reason, 'busy');
    } finally {
      raw.exec('ROLLBACK');
      raw.close();
    }
    assert.ok(Date.now() - started < 2000, 'bounded');
  });
});
