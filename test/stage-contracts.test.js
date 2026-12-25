// Worker-first: the engine's contract for each stage the job worker owns (intake, spec, build).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { tempDir } from './helpers/tmp.js';
import { WORKER_STAGES, acceptsFirstLine, isWorkerStage, stageContract } from '../factory/lib/stage-contracts.js';
import { TRANSITIONS } from '../factory/lib/job.js';
import { isKnownContract } from '../factory/lib/ensure-output.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const agents = JSON.parse(readFileSync(join(repo, 'factory/templates/agents.json'), 'utf8'));

test('the worker owns intake, spec and build, in that order', () => {
  assert.deepEqual(WORKER_STAGES, ['intake', 'spec', 'build']);
  assert.equal(isWorkerStage('spec'), true);
  for (const stage of ['gate', 'review', 'approve', 'needs-info', 'merged']) assert.equal(isWorkerStage(stage), false, stage);
});

test('a stage the worker does not own has no contract', () => {
  assert.throws(() => stageContract('review'), /not a worker stage: review/);
});

test('drift: each contract matches agents.json worker.stages (output file, extra files, first-line tokens) and its role file', () => {
  const { stages } = agents.worker;
  assert.deepEqual(Object.keys(stages), WORKER_STAGES);
  for (const stage of WORKER_STAGES) {
    const c = stageContract(stage);
    assert.ok(existsSync(join(repo, 'factory/roles', `${c.role}.md`)), `${stage}: factory/roles/${c.role}.md exists`);
    assert.equal(c.output, stages[stage].file);
    assert.deepEqual(c.alsoWrites, stages[stage].alsoWrites ?? []);
    // The first line the engine accepts names the same tokens the worker is told to print.
    const alternatives = c.firstLine.match(/\(([^)]+)\)/)?.[1]?.split('|') ?? [c.firstLine.replace(/^\^/, '')];
    for (const token of alternatives) assert.ok(stages[stage].tokens.includes(token.replace(/^# Spec: $/, '# Spec:')), `${stage}: ${token} is in the tokens`);
  }
});

test('the classic per-stage agents are gone from agents.json; the stage roles stay as files', () => {
  for (const role of ['intake', 'spec-writer', 'builder']) {
    assert.equal(agents[role], undefined, role);
    assert.ok(existsSync(join(repo, 'factory/roles', `${role}.md`)), role);
  }
});

test('permissions: only the worktree stage (build) is one the worker may edit source in', () => {
  assert.match(agents.worker.tools, /\bEdit\b/);
  assert.deepEqual(WORKER_STAGES.filter((s) => stageContract(s).permission === 'worktree'), ['build']);
});

test('a kit install, which ships factory/lib but not factory/templates, can load the contracts', () => {
  const kit = tempDir('stage-contracts-kit-');
  cpSync(join(repo, 'factory/lib'), join(kit, 'factory/lib'), { recursive: true });
  writeFileSync(join(kit, 'factory/package.json'), '{"type":"module"}\n');
  const probe = `import('${pathToFileURL(join(kit, 'factory/lib/stage-contracts.js')).href}').then((m) => console.log(m.stageContract('build').output))`;
  const res = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'build.md');
});

test('the Stop hook can execute every contract first line (no free-form regex)', () => {
  for (const stage of WORKER_STAGES) assert.equal(isKnownContract(stageContract(stage).firstLine), true, stage);
  assert.equal(isKnownContract('^.*$'), false);
});

test('first lines: the tokens the engine reads pass, anything else fails', () => {
  assert.equal(acceptsFirstLine('intake', 'ACCEPT'), true);
  assert.equal(acceptsFirstLine('intake', 'NEEDS-INFO the scope is unclear'), true);
  assert.equal(acceptsFirstLine('intake', 'ACCEPTED'), false);
  assert.equal(acceptsFirstLine('intake', 'REJECT'), true);
  assert.equal(acceptsFirstLine('intake', 'REJECTED'), false);
  assert.equal(acceptsFirstLine('intake', 'NEEDS-INFO:'), false);
  assert.equal(acceptsFirstLine('spec', '# Spec: Add a login button'), true);
  assert.equal(acceptsFirstLine('spec', '# Specification'), false);
  assert.equal(acceptsFirstLine('build', 'STATUS: READY'), true);
  assert.equal(acceptsFirstLine('build', 'STATUS: BLOCKED tests cannot run'), true);
  assert.equal(acceptsFirstLine('build', 'STATUS: DONE'), false);
  assert.equal(acceptsFirstLine('build', null), false);
});

test('every next stage of a contract is a transition the engine allows', () => {
  for (const stage of WORKER_STAGES) {
    for (const next of stageContract(stage).next) {
      assert.equal(typeof TRANSITIONS[`${stage}>${next}`], 'function', `${stage}>${next}`);
    }
  }
});

test('intake and spec contracts cover every transition out of their stage', () => {
  for (const stage of ['intake', 'spec']) {
    const fromEngine = Object.keys(TRANSITIONS).filter((k) => k.startsWith(`${stage}>`)).map((k) => k.split('>')[1]);
    assert.deepEqual([...stageContract(stage).next].sort(), fromEngine.sort(), stage);
  }
});

test('build ends at the gate; merged and rejected come from the PR, not from the worker', () => {
  assert.deepEqual(stageContract('build').next, ['gate']);
});

test('permissions: intake and spec only read the code, build writes the worktree', () => {
  assert.equal(stageContract('intake').permission, 'read');
  assert.equal(stageContract('spec').permission, 'read');
  assert.equal(stageContract('build').permission, 'worktree');
});

test('contracts are frozen: a caller cannot change what the engine enforces', () => {
  const c = stageContract('intake');
  assert.throws(() => { c.next.push('build'); }, TypeError);
  assert.throws(() => { c.permission = 'worktree'; }, TypeError);
});
