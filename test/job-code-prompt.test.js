// `job <id> prompt` tells the agents of a stage that the code tools work, and only when the index of this stage is ready (ADR 0002).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, ok, INTAKE } from './helpers/job-harness.js';
import { installed } from './helpers/fake-codegraph.js';
import { tempDir } from './helpers/tmp.js';

const LINE = /^Code index: ready \(eminzo mcp: code_explore, code_callers, code_impact, code_node; job \d{3,}-[a-z0-9-]+\)$/m;

const enable = (t, on) => {
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), code_index: { enabled: on } }));
};
async function toSpec(t) {
  t.issue(7, { title: 'Header abbreviate' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'none'));
  ok(t, await t.job(id, 'to', 'spec'));
  return id;
}
const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;

describe('job prompt: code index line', { concurrency: true }, () => {
  test('on and ready: one line names the tools and the job to pass', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    enable(t, true);
    const id = await toSpec(t);
    const out = await prompt(t, id);
    assert.match(out, LINE);
    assert.ok(out.includes(`job ${id})`));
    assert.equal(out.split('\n').filter((l) => l.startsWith('Code index:')).length, 1);
  });

  test('a job with related repositories says the tools cover the main repository only', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    enable(t, true);
    const id = await toSpec(t);
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    const job = JSON.parse(readFileSync(file, 'utf8'));
    job.repos = [{ name: 'api', main: false, worktree: join(t.root, '.worktrees', 'x-api') }, { name: 'web', main: true }];
    writeFileSync(file, `${JSON.stringify(job, null, 2)}\n`);
    const out = await prompt(t, id);
    assert.match(out, /^Code index: ready for the main repository only \(eminzo mcp: code_explore, code_callers, code_impact, code_node; job \d{3,}-[a-z0-9-]+\)$/m);
  });

  test('switched off: no line', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    const id = await toSpec(t);
    assert.doesNotMatch(await prompt(t, id), /Code index/);
  });

  test('on but not installed: no line', async () => {
    const t = setup();
    t.env.HOME = tempDir('cp-nohome-');
    enable(t, true);
    const id = await toSpec(t);
    assert.doesNotMatch(await prompt(t, id), /Code index/);
  });

  test('a failed index: no line', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    t.env.FAKE_MODE = 'fail';
    enable(t, true);
    const id = await toSpec(t);
    assert.equal(t.json(id).code_index.state, 'failed');
    assert.doesNotMatch(await prompt(t, id), /Code index/);
  });

  test('an index recorded for an earlier stage does not count for this one', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    enable(t, true);
    const id = await toSpec(t);
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    const job = JSON.parse(readFileSync(file, 'utf8'));
    job.code_index.stage = 'intake';
    writeFileSync(file, `${JSON.stringify(job, null, 2)}\n`);
    assert.doesNotMatch(await prompt(t, id), /Code index/);
  });
});
