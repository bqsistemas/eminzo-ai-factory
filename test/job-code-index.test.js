// The engine refreshes the job worktree's code index before the agents of spec, build and review run (ADR 0002),
// and records what happened in job.code_index; a switch off, a missing or a failing tool never stops the job.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, ok, INTAKE } from './helpers/job-harness.js';
import { installed } from './helpers/fake-codegraph.js';
import { tempDir } from './helpers/tmp.js';

function enable(t, on) {
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), code_index: { enabled: on } }));
}

async function toSpec(t) {
  t.issue(7, { title: 'Header abbreviate' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'none'));
  ok(t, await t.job(id, 'to', 'spec'));
  return id;
}
const toBuild = async (t, id) => {
  t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
  ok(t, await t.job(id, 'to', 'build'));
};

describe('job code index', { concurrency: true }, () => {
  test('switched off: nothing runs and the job records it', async () => {
    const t = setup();
    const fake = installed();
    t.env.HOME = fake.home;
    const id = await toSpec(t);
    assert.deepEqual(fake.calls(), []);
    assert.equal(t.json(id).code_index.state, 'off');
  });

  test('on: init when the spec starts, sync when the build starts, each recorded with its round', async () => {
    const t = setup();
    const fake = installed();
    t.env.HOME = fake.home;
    enable(t, true);
    const id = await toSpec(t);
    let rec = t.json(id).code_index;
    assert.deepEqual([rec.state, rec.mode, rec.stage], ['ok', 'init', 'spec']);
    await toBuild(t, id);
    rec = t.json(id).code_index;
    assert.deepEqual([rec.state, rec.mode, rec.stage], ['ok', 'sync', 'build']);
    assert.equal(typeof rec.ms, 'number');
    assert.ok(Date.parse(rec.at));
    assert.deepEqual(fake.calls().map((c) => c.argv[0]), ['init', 'sync']);
  });

  test('on but not installed: recorded as missing and the job goes on', async () => {
    const t = setup();
    t.env.HOME = tempDir('ci-nohome-');
    enable(t, true);
    const id = await toSpec(t);
    await toBuild(t, id);
    const job = t.json(id);
    assert.equal(job.stage, 'build');
    assert.equal(job.code_index.state, 'missing');
    assert.ok(job.code_index.problem);
  });

  test('a failing tool is recorded as failed and the job goes on', async () => {
    const t = setup();
    const fake = installed();
    t.env.HOME = fake.home;
    t.env.FAKE_MODE = 'fail';
    enable(t, true);
    const id = await toSpec(t);
    const job = t.json(id);
    assert.equal(job.stage, 'spec');
    assert.equal(job.code_index.state, 'failed');
  });

  test('`job capabilities` says whether the enabled index is installed, and says nothing extra while it is off', async () => {
    const t = setup();
    const fake = installed();
    t.env.HOME = fake.home;
    const off = (await t.job('capabilities')).stdout;
    assert.doesNotMatch(off, /code_index\.installed/);
    enable(t, true);
    assert.match((await t.job('capabilities')).stdout, /^code_index\.installed true 1\.6\.7$/m);
    t.env.HOME = tempDir('ci-nohome-');
    assert.match((await t.job('capabilities')).stdout, /^code_index\.installed false CodeGraph is not installed/m);
  });
});
