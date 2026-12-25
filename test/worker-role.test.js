// Worker-first PR 2: `job <id> role` prints the role of the job's current stage, and `job <id> prompt`
// names the stage (and carries the role with --with-role) so the worker needs no per-stage agent.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ok, repo, setup, toGate } from './helpers/job-harness.js';
import { tempDir } from './helpers/tmp.js';

const role = (name) => readFileSync(join(repo, 'factory/roles', `${name}.md`), 'utf8').trim();
const STAGE_ROLE = { intake: 'intake', spec: 'spec-writer', build: 'builder' };

async function jobAt(stage) {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  cpSync(join(repo, 'factory/roles'), join(t.root, 'factory/roles'), { recursive: true }); // a repo that commits its engine
  if (stage !== 'intake') {
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    writeFileSync(file, JSON.stringify({ ...t.json(id), stage }));
  }
  return { t, id };
}

describe('job <id> role', () => {
  for (const [stage, name] of Object.entries(STAGE_ROLE)) {
    test(`prints the ${name} role at the ${stage} stage`, async () => {
      const { t, id } = await jobAt(stage);
      const res = await t.job(id, 'role');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout.trim(), role(name));
    });
  }

  test('refuses a stage the worker does not own and names it', async () => {
    const { t, id } = await jobAt('gate');
    const res = await t.job(id, 'role');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*gate/m);
  });

  test('with the engine installed, no factory/bin path survives and commands read as eminzo <cmd>', async () => {
    const { t, id } = await jobAt('build');
    const engine = tempDir('worker-engine-');
    mkdirSync(join(engine, 'roles'));
    writeFileSync(join(engine, 'roles/builder.md'), 'Run factory/bin/job <id> prompt and factory/bin/gate.\n');
    t.env.EMINZO_ENGINE = engine;
    const res = await t.job(id, 'role');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /factory\/bin\//);
    assert.match(res.stdout, /eminzo job <id> prompt and eminzo gate/);
  });

  test('refuses when the installed engine has no role file instead of printing nothing', async () => {
    const { t, id } = await jobAt('spec');
    t.env.EMINZO_ENGINE = tempDir('worker-engine-empty-');
    const res = await t.job(id, 'role');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /refused: /);
  });
});

describe('job <id> prompt: Stage line and --with-role', () => {
  for (const stage of Object.keys(STAGE_ROLE)) {
    test(`Stage: ${stage} follows the Job folder, Round folder and Branch header, which stays first`, async () => {
      const { t, id } = await jobAt(stage);
      const res = await t.job(id, 'prompt');
      assert.equal(res.status, 0, res.stderr);
      const lines = res.stdout.split('\n');
      assert.match(lines[0], /^Job folder: /);
      const branch = lines.findIndex((l) => l.startsWith('Branch: factory/'));
      assert.ok(branch === 1 || (branch === 2 && lines[1].startsWith('Round folder: ')), res.stdout);
      assert.equal(lines[branch + 1], `Stage: ${stage}`);
      assert.equal(lines.filter((l) => l.startsWith('Stage: ')).length, 1);
    });
  }

  test('a non-worker stage has no Stage line', async () => {
    const t = setup();
    t.issue(7, { title: 'Cart' });
    const id = ok(t, await t.job('new', '7'));
    await toGate(t, id);
    const res = await t.job(id, 'prompt');
    assert.doesNotMatch(res.stdout, /^Stage: /m);
  });

  for (const [stage, name] of Object.entries(STAGE_ROLE)) {
    test(`--with-role appends the ${name} role after the block at ${stage}`, async () => {
      const { t, id } = await jobAt(stage);
      const plain = (await t.job(id, 'prompt')).stdout.trimEnd();
      const res = await t.job(id, 'prompt', '--with-role');
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout.trimEnd(), `${plain}\n\n## Role: ${name}\n\n${role(name)}`);
    });
  }

  test('--with-role is refused outside the worker stages', async () => {
    const t = setup();
    t.issue(7, { title: 'Cart' });
    const id = ok(t, await t.job('new', '7'));
    await toGate(t, id);
    const res = await t.job(id, 'prompt', '--with-role');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*gate/m);
  });
});
