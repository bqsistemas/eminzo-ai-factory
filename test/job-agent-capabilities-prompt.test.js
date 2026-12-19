// The prompt lines that make the agents USE the capabilities: the Code index line carries the question -> tool mapping, and
// the Memory tools line appears only where the agent has the tools (spec, build, approve) and only when memory is on.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, ok, INTAKE } from './helpers/job-harness.js';
import { setup as setupMerged, jobAt } from './helpers/job-pr-merged-harness.js';
import { installed } from './helpers/fake-codegraph.js';
import { installedEngram } from './helpers/fake-engram.js';
import { tempDir } from './helpers/tmp.js';

const PROJECT = 'repo:bqsistemas:eminzo-ai-factory';
const patch = (t, extra) => {
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...extra }));
};
const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;
const lines = (out, start) => out.split('\n').filter((l) => l.startsWith(start));
async function toSpec(t) {
  t.issue(7, { title: 'Header abbreviate' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'none'));
  ok(t, await t.job(id, 'to', 'spec'));
  return id;
}

describe('the Code index line carries the mapping', { concurrency: true }, () => {
  test('one line: where, who uses, what a change reaches (required before a shared symbol), one symbol, before grep', async () => {
    const t = setup();
    t.env.HOME = installed().home;
    patch(t, { code_index: { enabled: true } });
    const id = await toSpec(t);
    const found = lines(await prompt(t, id), 'Code index:');
    assert.deepEqual(found, [`Code index: ready (eminzo mcp, job ${id}): use code_explore (where), code_callers (who uses), code_impact (what a change reaches; required before changing a shared symbol), code_node (one symbol) before grep`]);
  });
});

describe('the Memory tools line', { concurrency: true }, () => {
  test('memory on, stage spec: one line names the tools and the repository project', async () => {
    const t = setup();
    t.env.HOME = installedEngram().home;
    patch(t, { memory: { enabled: true } });
    const id = await toSpec(t);
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), [`Memory tools: ready (eminzo mcp: memory_search, memory_get; repo ${PROJECT})`]);
  });

  test('memory off: no line', async () => {
    const t = setup();
    t.env.HOME = installedEngram().home;
    const id = await toSpec(t);
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), []);
  });

  test('stage intake has no tools, so no line', async () => {
    const t = setup();
    t.env.HOME = installedEngram().home;
    patch(t, { memory: { enabled: true } });
    t.issue(7, { title: 'Header abbreviate' });
    const id = ok(t, await t.job('new', '7'));
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), []);
  });

  test('memory on but Engram not installed or not trusted: no line', async () => {
    const t = setup();
    t.env.HOME = tempDir('mem-nohome-');
    patch(t, { memory: { enabled: true } });
    const id = await toSpec(t);
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), []);
    const broken = installedEngram({ sha: 'deadbeef' });
    t.env.HOME = broken.home;
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), []);
  });

  test('stage approve gets the line', async () => {
    const t = setupMerged();
    t.env.HOME = installedEngram().home;
    patch(t, { memory: { enabled: true } });
    const id = await jobAt(t, 'approve');
    assert.deepEqual(lines(await prompt(t, id), 'Memory tools:'), [`Memory tools: ready (eminzo mcp: memory_search, memory_get; repo ${PROJECT})`]);
  });
});
