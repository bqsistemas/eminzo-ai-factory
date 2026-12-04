// Project skills in a running job: the engine writes <job folder>/skills.md when the job starts and at the start of
// each round, resolved from the main checkout and the home folder (never the job worktree), and adds a prompt line only
// when the file exists. Each test builds its own FACTORY_ROOT; HOME is a throwaway folder, never the real one.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { git, setup, ok, INTAKE } from './helpers/job-harness.js';

const addSkill = (base, dir, name) => {
  const file = join(base, dir, 'skills', name, 'SKILL.md');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `# ${name}\n`);
  return file;
};

const declare = (t, skills) => {
  const file = join(t.root, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (skills === undefined) delete config.skills; else config.skills = skills;
  writeFileSync(file, JSON.stringify(config, null, 2));
};

const skillsFile = (t, id) => join(t.root, 'factory/jobs', id, 'skills.md');

describe('project skills in a job', { concurrency: true }, () => {
  const fresh = () => {
    const t = setup();
    t.env.HOME = mkdtempSync(join(tmpdir(), 'skills-home-'));
    t.env.USERPROFILE = t.env.HOME;
    return t;
  };
  const newJob = async (t, n = 7) => {
    t.issue(n, { title: 'Checkout steps' });
    return ok(t, await t.job('new', String(n)));
  };
  const toBuild = async (t, id) => {
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
  };
  const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;

  test('AC-1: with skills unset or empty no skills.md is written and the prompt has no Skills line', async () => {
    for (const value of [undefined, []]) {
      const t = fresh();
      addSkill(t.root, '.claude', 'checkout-ux');
      declare(t, value);
      const id = await newJob(t);
      assert.equal(existsSync(skillsFile(t, id)), false);
      await toBuild(t, id);
      assert.equal(existsSync(skillsFile(t, id)), false);
      assert.doesNotMatch(await prompt(t, id), /Skills:/);
    }
  });

  test('AC-2: job new writes skills.md with the absolute path and source repo, and the prompt points at it', async () => {
    const t = fresh();
    const path = addSkill(t.root, '.claude', 'checkout-ux');
    declare(t, ['checkout-ux']);
    const id = await newJob(t);
    const text = readFileSync(skillsFile(t, id), 'utf8');
    assert.ok(text.includes(path));
    assert.match(text, /\| checkout-ux \| .*SKILL\.md \| repo \|/);
    assert.doesNotMatch(await prompt(t, id), /^Skills:/m, 'intake does not read skills');
    await toBuild(t, id);
    assert.match(await prompt(t, id), new RegExp(`^Skills: factory/jobs/${id}/skills\\.md$`, 'm'));
  });

  test('AC-3: a skill added only in the job worktree is never listed', async () => {
    const t = fresh();
    declare(t, ['checkout-ux']);
    const id = await newJob(t);
    await toBuild(t, id);
    const wt = t.json(id).worktree;
    addSkill(wt, '.claude', 'checkout-ux');
    git(wt, 'add', '-f', '.');
    git(wt, 'commit', '-q', '-m', 'add skill');
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
    t.pr(31, `factory/${id}`);
    ok(t, await t.job(id, 'to', 'gate'));
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n\n- [blocker] `app.txt:1`: wrong\n');
    ok(t, await t.job(id, 'to', 'build'));
    const text = readFileSync(skillsFile(t, id), 'utf8');
    assert.ok(!text.includes(wt));
    assert.match(text, /\| checkout-ux \| \(missing\) \| missing \|/);
  });

  test('AC-4: a skill only in the home folder is listed as home, and the repo copy wins', async () => {
    const t = fresh();
    const home = addSkill(t.env.HOME, '.claude', 'personal');
    addSkill(t.env.HOME, '.claude', 'both');
    const repo = addSkill(t.root, '.agents', 'both');
    declare(t, ['personal', 'both']);
    const id = await newJob(t);
    const text = readFileSync(skillsFile(t, id), 'utf8');
    assert.ok(text.includes(`| personal | ${home} | home |`));
    assert.ok(text.includes(`| both | ${repo} | repo |`));
  });

  test('AC-5: a skill that resolves nowhere is listed as missing and the job still moves on', async () => {
    const t = fresh();
    declare(t, ['ghost']);
    const id = await newJob(t);
    assert.match(readFileSync(skillsFile(t, id), 'utf8'), /ghost.*missing/i);
    await toBuild(t, id);
    assert.equal(t.json(id).stage, 'build');
  });

  test('AC-6: a malformed value is ignored with a warning and the job starts', async () => {
    const t = fresh();
    declare(t, '../../etc');
    t.issue(8, { title: 'Checkout steps' });
    const res = await t.job('new', '8');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /warning: skills/);
    assert.equal(existsSync(skillsFile(t, res.stdout.trim())), false);
  });

  test('the file is rewritten at the start of each round, and a stale one is removed when no skill is declared any more', async () => {
    const t = fresh();
    addSkill(t.root, '.claude', 'checkout-ux');
    declare(t, ['checkout-ux']);
    const id = await newJob(t);
    await toBuild(t, id);
    assert.equal(existsSync(skillsFile(t, id)), true);
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
    t.pr(31, `factory/${id}`);
    ok(t, await t.job(id, 'to', 'gate'));
    t.write(id, 'round-1/checks.md', 'GATE: PASS\n');
    ok(t, await t.job(id, 'to', 'review'));
    t.write(id, 'round-1/review-code.md', 'VERDICT: CHANGES\n\n- [blocker] `app.txt:1`: wrong\n');
    declare(t, []);
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).round, 2);
    assert.equal(existsSync(skillsFile(t, id)), false);
    assert.doesNotMatch(await prompt(t, id), /Skills:/);
  });
});
