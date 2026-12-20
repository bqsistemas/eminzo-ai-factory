// Worker-first PR 3b: `job <id> prompt --resume` gives a fresh worker the files to read first, and the `stage` session reason
// (a runtime that cannot continue a subagent starts a fresh worker per stage and round).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ok, repo, setup } from './helpers/job-harness.js';
import { SESSION_REASONS } from '../factory/lib/worker-session.js';

const role = (name) => readFileSync(join(repo, 'factory/roles', `${name}.md`), 'utf8').trim();

async function jobAt(stage, patch = {}) {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  cpSync(join(repo, 'factory/roles'), join(t.root, 'factory/roles'), { recursive: true });
  if (stage !== 'intake' || Object.keys(patch).length) t.write(id, 'job.json', JSON.stringify({ ...t.json(id), stage, ...patch }));
  return { t, id, folder: `${join(t.root, 'factory/jobs', id)}/` };
}
const resumeLine = (stdout) => stdout.split('\n').find((l) => l.startsWith('Resume: '));
const prompt = async (t, id, ...flags) => {
  const res = await t.job(id, 'prompt', ...flags);
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};

describe('job <id> prompt --resume', () => {
  test('no flag, no Resume line', async () => {
    const { t, id } = await jobAt('intake');
    assert.equal(resumeLine(await prompt(t, id)), undefined);
  });

  test('intake reads issue.md, with absolute paths, right after the Stage line', async () => {
    const { t, id, folder } = await jobAt('intake');
    const lines = (await prompt(t, id, '--resume')).split('\n');
    const at = lines.findIndex((l) => l === 'Stage: intake');
    assert.equal(lines[at + 1], `Resume: read ${folder}issue.md first.`);
  });

  test('spec reads issue.md and intake.md, and the spec review notes only when the prompt names them', async () => {
    const { t, id, folder } = await jobAt('spec');
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}issue.md, ${folder}intake.md first.`);
    const withNotes = await jobAt('spec', { spec_notes: 'spec-review-notes.md' });
    const out = await prompt(withNotes.t, withNotes.id, '--resume');
    assert.match(out, /^Spec review notes: /m);
    assert.equal(resumeLine(out), `Resume: read ${withNotes.folder}issue.md, ${withNotes.folder}intake.md, ${withNotes.folder}spec.md, ${withNotes.folder}spec-review-notes.md first.`);
  });

  test('a promoted xs job at spec also reads the xs round build.md, when it exists', async () => {
    const { t, id, folder } = await jobAt('spec', { promoted_from: 'xs', round: 2 });
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}issue.md, ${folder}intake.md first.`);
    t.write(id, 'round-1/build.md', 'STATUS: DONE\n');
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}issue.md, ${folder}intake.md, ${folder}round-1/build.md first.`);
    // The xs round is the one recorded at promotion, not a fixed round 1.
    const later = await jobAt('spec', { promoted_from: 'xs', promoted_round: 2, round: 3 });
    later.t.write(later.id, 'round-1/build.md', 'STATUS: DONE\n');
    later.t.write(later.id, 'round-2/build.md', 'STATUS: DONE\n');
    assert.equal(resumeLine(await prompt(later.t, later.id, '--resume')), `Resume: read ${later.folder}issue.md, ${later.folder}intake.md, ${later.folder}round-2/build.md first.`);
  });

  test('build round 1 reads spec.md, and plan.md only when it exists', async () => {
    const { t, id, folder } = await jobAt('build', { round: 1 });
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}spec.md first.`);
    t.write(id, 'plan.md', '# Plan\n');
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}spec.md, ${folder}plan.md first.`);
  });

  test('an xs build reads intake.md instead of spec.md', async () => {
    const { t, id, folder } = await jobAt('build', { round: 1, lane: 'xs' });
    assert.equal(resumeLine(await prompt(t, id, '--resume')), `Resume: read ${folder}intake.md first.`);
  });

  test('build round 2 also reads the previous round build.md and folder', async () => {
    const { t, id, folder } = await jobAt('build', { round: 2 });
    assert.equal(resumeLine(await prompt(t, id, '--resume')),
      `Resume: read ${folder}spec.md, ${folder}round-1/build.md (## Notes for the next round), then the rest of ${folder}round-1/ first.`);
  });

  test('--with-role keeps the order: block, Resume inside it, then the role, in either flag order', async () => {
    const { t, id } = await jobAt('spec');
    const plain = (await prompt(t, id, '--resume')).trimEnd();
    const expected = `${plain}\n\n## Role: spec-writer\n\n${role('spec-writer')}`;
    assert.equal((await prompt(t, id, '--with-role', '--resume')).trimEnd(), expected);
    assert.equal((await prompt(t, id, '--resume', '--with-role')).trimEnd(), expected);
    assert.ok(plain.split('\n').includes(resumeLine(plain)));
  });

  test('is refused outside the worker stages', async () => {
    const { t, id } = await jobAt('gate');
    const res = await t.job(id, 'prompt', '--resume');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*gate/m);
  });

  test('unknown or repeated flags are a usage error', async () => {
    const { t, id } = await jobAt('intake');
    for (const flags of [['--bogus'], ['--resume', '--resume']]) {
      const res = await t.job(id, 'prompt', ...flags);
      assert.equal(res.status, 2, flags.join(' '));
    }
  });
});

describe('worker session reason: stage', () => {
  test('is a documented reason', () => assert.ok(SESSION_REASONS.includes('stage')));

  test('is accepted at any time, before and after other sessions, and records the stage and round', async () => {
    const { t, id } = await jobAt('intake');
    ok(t, await t.job(id, 'worker', 'started', 'stage'));
    ok(t, await t.job(id, 'worker', 'started', 'stage'));
    const sessions = t.json(id).worker_sessions;
    assert.equal(sessions.length, 2);
    assert.deepEqual(sessions.map((s) => [s.stage, s.reason]), [['intake', 'stage'], ['intake', 'stage']]);
  });
});
