// Project skills: the names a repository declares in factory/config.json `skills`, resolved from the MAIN checkout
// (never the job worktree) and then the home folder, and listed for the roles in <job folder>/skills.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { declaredSkills, resolveSkills, skillsMarkdown, syncSkillsFile, validSkillName } from '../factory/lib/skills.js';

const tmp = (name) => mkdtempSync(join(tmpdir(), `skills-${name}-`));
const skill = (base, dir, name, body = `# ${name}\n`) => {
  const folder = join(base, dir, 'skills', name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), body);
  return join(folder, 'SKILL.md');
};
// Both folders are injected, so no test touches the real home.
const setup = () => ({ root: tmp('root'), home: tmp('home'), job: tmp('job') });

test('AC-1: with skills unset or empty nothing is declared and no skills.md is written', () => {
  for (const config of [{}, { skills: [] }, undefined, { skills: null }]) {
    const { root, home, job } = setup();
    skill(root, '.claude', 'checkout-ux');
    assert.deepEqual(declaredSkills(config).names, []);
    assert.equal(syncSkillsFile({ root, home, jobFolder: job, config, stderr: { write() {} } }).written, false);
    assert.equal(existsSync(join(job, 'skills.md')), false);
  }
});

test('AC-1: a skills.md left by an earlier config is removed when no skill is declared any more', () => {
  const { root, home, job } = setup();
  skill(root, '.claude', 'checkout-ux');
  syncSkillsFile({ root, home, jobFolder: job, config: { skills: ['checkout-ux'] } });
  assert.equal(existsSync(join(job, 'skills.md')), true);
  syncSkillsFile({ root, home, jobFolder: job, config: { skills: [] } });
  assert.equal(existsSync(join(job, 'skills.md')), false);
});

test('AC-2: a skill in the main checkout .claude/skills is listed with its absolute path and source repo', () => {
  const { root, home, job } = setup();
  const path = skill(root, '.claude', 'checkout-ux');
  const { entries } = resolveSkills({ root, home, config: { skills: ['checkout-ux'] } });
  assert.deepEqual(entries, [{ name: 'checkout-ux', path, source: 'repo' }]);
  syncSkillsFile({ root, home, jobFolder: job, config: { skills: ['checkout-ux'] } });
  const text = readFileSync(join(job, 'skills.md'), 'utf8');
  assert.match(text, /checkout-ux/);
  assert.ok(text.includes(path));
  assert.match(text, /repo/);
});

test('AC-2: a skill only in .agents/skills is found, and .claude wins when both exist', () => {
  const { root, home } = setup();
  const agents = skill(root, '.agents', 'api-errors');
  skill(root, '.agents', 'both');
  const claude = skill(root, '.claude', 'both');
  const { entries } = resolveSkills({ root, home, config: { skills: ['api-errors', 'both'] } });
  assert.deepEqual(entries, [{ name: 'api-errors', path: agents, source: 'repo' }, { name: 'both', path: claude, source: 'repo' }]);
});

test('AC-3: a skill that exists only in the job worktree is never listed', () => {
  const { root, home, job } = setup();
  const worktree = join(root, '.worktrees', '001-x');
  skill(worktree, '.claude', 'checkout-ux');
  const { entries } = resolveSkills({ root, home, config: { skills: ['checkout-ux'] } });
  assert.deepEqual(entries, [{ name: 'checkout-ux', missing: true }]);
  syncSkillsFile({ root, home, jobFolder: job, config: { skills: ['checkout-ux'] } });
  assert.ok(!readFileSync(join(job, 'skills.md'), 'utf8').includes(worktree));
});

test('AC-4: a skill found only in the home folder is listed with source home; the repo copy wins when both exist', () => {
  const { root, home } = setup();
  const homeOnly = skill(home, '.claude', 'personal');
  const homeAgents = skill(home, '.agents', 'agents-only');
  skill(home, '.claude', 'both');
  const repo = skill(root, '.agents', 'both');
  const { entries } = resolveSkills({ root, home, config: { skills: ['personal', 'agents-only', 'both'] } });
  assert.deepEqual(entries, [
    { name: 'personal', path: homeOnly, source: 'home' },
    { name: 'agents-only', path: homeAgents, source: 'home' },
    { name: 'both', path: repo, source: 'repo' },
  ]);
});

test('AC-4: a home skill that is a symlink is followed, not rejected', () => {
  const { root, home } = setup();
  const target = tmp('target');
  writeFileSync(join(target, 'SKILL.md'), '# linked\n');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  symlinkSync(target, join(home, '.claude', 'skills', 'linked'));
  const { entries } = resolveSkills({ root, home, config: { skills: ['linked'] } });
  assert.deepEqual(entries, [{ name: 'linked', path: join(home, '.claude', 'skills', 'linked', 'SKILL.md'), source: 'home' }]);
});

test('AC-5: a skill that resolves nowhere is listed as missing with a warning, and the job goes on', () => {
  const { root, home, job } = setup();
  const result = syncSkillsFile({ root, home, jobFolder: job, config: { skills: ['ghost'] } });
  assert.equal(result.written, true);
  const text = readFileSync(join(job, 'skills.md'), 'utf8');
  assert.match(text, /ghost/);
  assert.match(text, /missing/i);
  assert.match(text, /warning/i);
});

test('AC-6: a skills value that is not an array of names is ignored with a warning', () => {
  for (const bad of ['checkout-ux', { a: 1 }, 7, true]) {
    const r = declaredSkills({ skills: bad });
    assert.deepEqual(r.names, []);
    assert.equal(r.warnings.length, 1);
  }
});

test('AC-6: names with a slash, a backslash, .. , a leading dot, or that are empty or not strings are ignored with a warning', () => {
  const bad = ['a/b', 'a\\b', '..', '../x', 'x/..', '.hidden', '', ' ', 'a b', 5, null, '/etc'];
  for (const name of bad) assert.equal(validSkillName(name), false, String(name));
  for (const name of ['checkout-ux', 'api_errors', 'v2.1', 'A1']) assert.equal(validSkillName(name), true, name);
  const r = declaredSkills({ skills: ['ok', ...bad, 'ok'] });
  assert.deepEqual(r.names, ['ok']);
  assert.equal(r.warnings.length, bad.length);
});

test('AC-6: a malicious name never reaches the filesystem outside the skills folders', () => {
  const { root, home, job } = setup();
  writeFileSync(join(root, 'SKILL.md'), 'secret');
  mkdirSync(join(root, '.claude', 'skills'), { recursive: true });
  writeFileSync(join(root, '.claude', 'SKILL.md'), 'secret');
  const config = { skills: ['..', '../..', '../../..'] };
  assert.deepEqual(resolveSkills({ root, home, config }).entries, []);
  assert.equal(syncSkillsFile({ root, home, jobFolder: job, config, stderr: { write() {} } }).written, false);
});

test('a duplicate name is listed once, in declaration order', () => {
  const { root, home } = setup();
  skill(root, '.claude', 'a');
  skill(root, '.claude', 'b');
  assert.deepEqual(declaredSkills({ skills: ['b', 'a', 'b'] }).names, ['b', 'a']);
  assert.deepEqual(resolveSkills({ root, home, config: { skills: ['b', 'a', 'b'] } }).entries.map((e) => e.name), ['b', 'a']);
});

test('skills.md says what is for what: read each path, skills never change the process', () => {
  const text = skillsMarkdown({ entries: [{ name: 'x', path: '/p/SKILL.md', source: 'repo' }, { name: 'y', missing: true }], warnings: [] });
  assert.match(text, /^# Project skills/);
  assert.match(text, /\| x \| \/p\/SKILL\.md \| repo \|/);
  assert.match(text, /\| y \| \(missing\) \| missing \|/);
});

test('a missing SKILL.md folder (directory without the file) counts as missing', () => {
  const { root, home } = setup();
  mkdirSync(join(root, '.claude', 'skills', 'empty'), { recursive: true });
  assert.deepEqual(resolveSkills({ root, home, config: { skills: ['empty'] } }).entries, [{ name: 'empty', missing: true }]);
});

test('AC-8: no role gets the Skill tool or any new one, and the rendered adapters are in sync', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const agents = JSON.parse(readFileSync(join(repo, 'factory/templates/agents.json'), 'utf8'));
  const expected = {
    intake: 'Read, Grep, Glob, Write', 'spec-writer': 'Read, Grep, Glob, Write', builder: 'Read, Grep, Glob, Bash, Edit, Write',
    'review-code': 'Read, Grep, Glob, Bash, Write', 'review-security': 'Read, Grep, Glob, Bash, Write', 'review-ui': 'Read, Grep, Glob, Bash, Write',
    'review-ux': 'Read, Grep, Glob, Bash, Write', approver: 'Read, Grep, Glob, Bash, Write',
  };
  assert.deepEqual(Object.fromEntries(Object.entries(agents).map(([role, def]) => [role, def.tools])), expected);
  execFileSync(process.execPath, [join(repo, 'cli/scripts/sync-agents.mjs'), '--check'], { cwd: repo, stdio: 'pipe' });
});
