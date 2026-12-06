// finish() shares the record on factory/learnings, best effort: with sharing off nothing is pushed, and with no network the
// job still finishes and only a warning is printed. Fake-gh harness shared with the job-pr-merged scenarios.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { setup, ok, jobAt } from './helpers/job-pr-merged-harness.js';

const remoteFiles = (t) => {
  try {
    return execFileSync('git', ['ls-tree', '-r', '--name-only', 'factory/learnings', '--', 'factory/learnings'], { cwd: t.origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch { return []; }
};

describe('finish shares the learning record', { concurrency: true }, () => {
  test('a merged job leaves its record on the remote factory/learnings branch', async () => {
    const t = setup();
    const id = await jobAt(t, 'review');
    t.setPr(31, { state: 'MERGED' });
    assert.equal(ok(t, await t.job(id, 'to', 'merged')), `${id} merged`);
    assert.deepEqual(remoteFiles(t).map((f) => f.replace(/\d{4}-\d{2}-\d{2}/, 'DATE')), [`factory/learnings/DATE-${id}.md`]);
  });

  test('learnings.share false keeps the record local', async () => {
    const t = setup();
    const file = join(t.root, 'factory/config.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), learnings: { share: false } }));
    const id = await jobAt(t, 'review');
    t.setPr(31, { state: 'MERGED' });
    assert.equal(ok(t, await t.job(id, 'to', 'merged')), `${id} merged`);
    assert.deepEqual(remoteFiles(t), []);
  });

  test('with no network the job is still merged and a warning is printed', async () => {
    const t = setup();
    const id = await jobAt(t, 'review');
    t.setPr(31, { state: 'MERGED' });
    execFileSync('git', ['remote', 'set-url', 'origin', join(t.dir, 'gone.git')], { cwd: t.root });
    const res = await t.job(id, 'to', 'merged');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /warning: learning records not shared/);
    assert.equal(t.json(id).stage, 'merged');
  });
});
