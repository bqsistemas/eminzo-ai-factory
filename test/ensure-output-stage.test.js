// Worker-first PR 2: `ensure-output --stage` checks the output of the stage job.json says the job is at, so
// one Stop hook serves the job worker for intake, spec and build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isKnownContract } from '../factory/lib/ensure-output.js';
import { WORKER_STAGES, stageContract } from '../factory/lib/stage-contracts.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'factory/bin/ensure-output');
const ID = '007-demo-job';

function fixture({ stage, prompt } = {}) {
  const root = tempDir('eo-stage-');
  const job = join(root, 'factory/jobs', ID);
  mkdirSync(job, { recursive: true });
  if (stage) writeFileSync(join(job, 'job.json'), JSON.stringify({ id: ID, stage }));
  const transcript = join(tempDir('eo-stage-tr-'), 'agent.jsonl');
  const text = prompt ?? `Stage: ${stage}\nJob folder: ${job}/\nBranch: factory/${ID}\n`;
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
  const run = () => spawnSync(bin, ['--stage'], {
    encoding: 'utf8', input: JSON.stringify({ agent_transcript_path: transcript }), env: { ...process.env, FACTORY_ROOT: root },
  });
  return { root, job, transcript, run, write: (file, text2) => writeFileSync(join(job, file), text2) };
}

const VALID = { intake: 'ACCEPT\nRISK: low\n', spec: '# Spec: cart\n', build: 'STATUS: READY\n' };
const WRONG = { intake: 'accepted\n', spec: '# Specification\n', build: 'READY\n' };

test('every worker stage contract is a first-line pattern the hook executes', () => {
  for (const stage of WORKER_STAGES) assert.ok(isKnownContract(stageContract(stage).firstLine), stage);
});

for (const stage of WORKER_STAGES) {
  const { output } = stageContract(stage);

  test(`${stage}: blocks when ${output} is missing and names the file`, () => {
    const fx = fixture({ stage });
    const res = fx.run();
    assert.equal(res.status, 2);
    assert.ok(res.stderr.includes(join(fx.job, output)), res.stderr);
    assert.match(res.stderr, /missing/);
  });

  test(`${stage}: blocks when the first line of ${output} is wrong`, () => {
    const fx = fixture({ stage });
    fx.write(output, WRONG[stage]);
    const res = fx.run();
    assert.equal(res.status, 2);
    assert.match(res.stderr, /first line/);
  });

  test(`${stage}: passes when ${output} is valid`, () => {
    const fx = fixture({ stage });
    fx.write(output, VALID[stage]);
    assert.equal(fx.run().status, 0);
  });
}

test('follows job.json: at spec, a valid intake.md does not stand in for spec.md', () => {
  const fx = fixture({ stage: 'spec' });
  fx.write('intake.md', VALID.intake);
  const res = fx.run();
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes('spec.md'), res.stderr);
  fx.write('spec.md', VALID.spec);
  assert.equal(fx.run().status, 0);
});

test('a stage the worker does not own passes, whatever files exist', () => {
  const fx = fixture({ stage: 'gate' });
  assert.equal(fx.run().status, 0);
});

test('no job context, no job.json or an unreadable job.json passes (fail open)', () => {
  assert.equal(fixture({ prompt: 'Just a prompt\n' }).run().status, 0);
  assert.equal(fixture({}).run().status, 0); // job folder named, no job.json
  const fx = fixture({ stage: 'build' });
  fx.write('job.json', '{not json');
  assert.equal(fx.run().status, 0);
});

test('without hook input there is nothing to resolve, and the check passes', () => {
  const res = spawnSync(bin, ['--stage'], { encoding: 'utf8', input: '', env: { ...process.env } });
  assert.equal(res.status, 0);
});

test('blocks at most MAX_BLOCKS times per transcript, then lets go', () => {
  const fx = fixture({ stage: 'build' });
  assert.equal(fx.run().status, 2);
  assert.equal(fx.run().status, 2);
  assert.equal(fx.run().status, 0);
  assert.equal(fx.run().status, 2, 'the counter was reset by the release');
});

test('a pass resets the counter', () => {
  const fx = fixture({ stage: 'build' });
  assert.equal(fx.run().status, 2);
  fx.write('build.md', VALID.build);
  assert.equal(fx.run().status, 0);
  assert.deepEqual(readdirSync(join(fx.root, 'factory/jobs/.ensure-output')), []);
});

test('--stage takes no other argument', () => {
  const res = spawnSync(bin, ['--stage', 'build.md'], { encoding: 'utf8', input: '' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /^usage: /);
});
