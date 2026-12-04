// Project skills: skills.md must be fresh at every transition that hands work to a role that reads it (spec-writer,
// builder, code/ui/ux reviewers). The engine refreshes it where a job enters the spec, build or review stage, so a team
// that adds or removes `skills` while a job waits is followed by the next agent. Each test declares skills only AFTER
// `job new`, so the file can only come from the refresh under test.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setup, ok, intaken, xsToBuild, xsToGate } from './helpers/lane-xs-harness.js';

const READY = 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n';
const SPEC = '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n';

const fresh = () => {
  const t = setup();
  t.env.HOME = mkdtempSync(join(tmpdir(), 'skills-home-'));
  t.env.USERPROFILE = t.env.HOME;
  const file = join(t.root, '.claude/skills/checkout-ux/SKILL.md');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '# checkout-ux\n');
  return t;
};
const declare = (t, skills) => {
  const file = join(t.root, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (skills === undefined) delete config.skills; else config.skills = skills;
  writeFileSync(file, JSON.stringify(config));
};
const has = (t, id) => existsSync(join(t.root, 'factory/jobs', id, 'skills.md'));
const prompt = async (t, id, ...role) => (await t.job(id, 'prompt', ...role)).stdout;

describe('skills.md refresh points', { concurrency: true }, () => {
  test('intake>spec: skills declared after job new are in the file when the spec-writer runs, and a removed name disappears at build', async () => {
    const t = fresh();
    const id = await intaken(t, { intake: { size: 'm' } });
    assert.equal(has(t, id), false);
    declare(t, ['checkout-ux']);
    ok(t, await t.job(id, 'to', 'spec'));
    assert.equal(has(t, id), true, 'present at spec');
    t.write(id, 'spec.md', SPEC);
    declare(t, []);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(has(t, id), false, 'removed at build');
  });

  test('spec>build: skills declared while the job waits at spec reach the builder', async () => {
    const t = fresh();
    const id = await intaken(t, { intake: { size: 'm' } });
    ok(t, await t.job(id, 'to', 'spec'));
    assert.equal(has(t, id), false);
    t.write(id, 'spec.md', SPEC);
    declare(t, ['checkout-ux']);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(has(t, id), true);
  });

  test('xs: intake>build writes the file for the builder', async () => {
    const t = fresh();
    declare(t, undefined);
    const id = await intaken(t, { labels: [{ name: 'factory' }, { name: 'factory:xs' }] });
    declare(t, ['checkout-ux']);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).lane, 'xs');
    assert.equal(has(t, id), true);
  });

  test('gate>review: skills declared while the gate ran reach the reviewers', async () => {
    const t = fresh();
    const id = await xsToBuild(t);
    await xsToGate(t, id);
    assert.equal(has(t, id), false);
    declare(t, ['checkout-ux']);
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    assert.equal(has(t, id), true);
  });

  test('gate>build (retry in the same round): the file follows the config', async () => {
    const t = fresh();
    const id = await xsToBuild(t);
    await xsToGate(t, id);
    declare(t, ['checkout-ux']);
    t.write(id, 'round-1/checks.md', 'GATE: FAIL\n\nboom\n');
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).round, 1);
    assert.equal(has(t, id), true);
  });

  test('review>build (next round): a removed name disappears', async () => {
    const t = fresh();
    declare(t, ['checkout-ux']);
    const id = await intaken(t, { intake: { size: 'm' } });
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', SPEC);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(has(t, id), true);
    await xsToGate(t, id);
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n\n- [blocker] x.js:1 wrong\n');
    t.write(id, 'round-1/review-ui.md', 'VERDICT: PASS\n');
    declare(t, []);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).round, 2);
    assert.equal(has(t, id), false);
  });

  test('promote: the spec-writer of the promoted job gets the current skills', async () => {
    const t = fresh();
    const id = await xsToBuild(t);
    await xsToGate(t, id);
    declare(t, ['checkout-ux']);
    t.write(id, 'round-1/checks.md', 'GATE: FAIL\n');
    assert.equal(ok(t, await t.job(id, 'promote')), `${id} spec`);
    assert.equal(has(t, id), true);
  });

  test('resume: needs-human>spec and needs-human>build without a PR refresh the file', async () => {
    for (const [stage, prepare] of [['spec', async () => {}], ['build', async (t, id) => { t.write(id, 'spec.md', SPEC); ok(t, await t.job(id, 'to', 'build')); }]]) {
      const t = fresh();
      const id = await intaken(t, { intake: { size: 'm' } });
      ok(t, await t.job(id, 'to', 'spec'));
      await prepare(t, id);
      ok(t, await t.job(id, 'to', 'needs-human', '--note', 'stuck'));
      assert.equal(has(t, id), false);
      declare(t, ['checkout-ux']);
      ok(t, await t.job(id, 'to', stage));
      assert.equal(has(t, id), true, `resumed to ${stage}`);
    }
  });

  test('revise-spec: spec-review>spec refreshes the file', async () => {
    const t = fresh();
    const cfg = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
    cfg.spec_review = true;
    writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify(cfg));
    const id = await intaken(t, { intake: { size: 'm' } });
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', SPEC);
    ok(t, await t.job(id, 'to', 'spec-review'));
    declare(t, ['checkout-ux']);
    cfg.skills = ['checkout-ux'];
    writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify(cfg));
    writeFileSync(join(t.dir, 'notes.md'), 'make it shorter\n');
    const res = await t.job(id, 'revise-spec', '--notes-file', join(t.dir, 'notes.md'));
    assert.equal(res.status, 0, res.stderr);
    assert.equal(t.json(id).stage, 'spec');
    assert.equal(has(t, id), true);
  });
});

describe('the Skills: prompt line follows the role', { concurrency: true }, () => {
  test('spec and build prompts carry it; intake and approver prompts never do', async () => {
    const t = fresh();
    declare(t, ['checkout-ux']);
    const id = await intaken(t, { intake: { size: 'm' } });
    assert.equal(has(t, id), true);
    assert.doesNotMatch(await prompt(t, id), /^Skills:/m, 'intake stage');
    ok(t, await t.job(id, 'to', 'spec'));
    assert.match(await prompt(t, id), /^Skills: /m, 'spec stage');
    t.write(id, 'spec.md', SPEC);
    ok(t, await t.job(id, 'to', 'build'));
    assert.match(await prompt(t, id), /^Skills: /m, 'build stage');
  });

  test('review: code, ui and ux prompts carry it; the security prompt (a role argument) never does', async () => {
    const t = fresh();
    declare(t, ['checkout-ux']);
    const id = await xsToBuild(t);
    await xsToGate(t, id);
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    assert.match(await prompt(t, id), /^Skills: /m);
    assert.match(await prompt(t, id, 'review-code'), /^Skills: /m);
    assert.match(await prompt(t, id, 'review-ui'), /^Skills: /m);
    assert.match(await prompt(t, id, 'review-ux'), /^Skills: /m);
    assert.doesNotMatch(await prompt(t, id, 'review-security'), /^Skills:/m);
  });

  test('approver and intake roles never get the line, whatever the stage', async () => {
    const t = fresh();
    declare(t, ['checkout-ux']);
    const id = await xsToBuild(t);
    for (const role of ['intake', 'approver']) assert.doesNotMatch(await prompt(t, id, role), /^Skills:/m, role);
    assert.match(await prompt(t, id, 'builder'), /^Skills: /m);
  });

  test('an unknown role is refused', async () => {
    const t = fresh();
    const id = await intaken(t);
    const res = await t.job(id, 'prompt', 'janitor');
    assert.notEqual(res.status, 0);
  });
});
