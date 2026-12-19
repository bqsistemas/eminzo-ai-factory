// ADR 0001, roles and skills half: intake may ask (CLARIFY), the spec writer and the approver respect the agreements, and the
// orchestrator detail lives in a reference the engine serves (`eminzo show skill/clarify.md`), shared by Claude and Codex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from '../cli/build.mjs';
import { engineCommands } from '../cli/src/adapters.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(repo, path), 'utf8');
const CLAUDE_SKILL = '.claude/skills/eminzo-factory/SKILL.md';
const CODEX_SKILL = '.agents/skills/eminzo-factory/SKILL.md';
const markers = (text) => [...text.matchAll(/<!-- rule: ([a-z0-9-]+) -->/g)].map((m) => m[1]).sort();

test('intake knows when it may CLARIFY, what to ask and how to use the agreements', () => {
  const intake = read('factory/roles/intake.md');
  for (const part of ['Clarify: allowed', 'CLARIFY', '## Questions', '- Options:', '- Recommended:', '- Why it matters:', 'Clarifications: <path>', '## Decisions',
    'scope', 'who it is for', 'data', 'edge cases', 'risk and surfaces', 'definition of done', 'at most 5', '## Team comments']) {
    assert.ok(intake.includes(part), `intake.md mentions ${part}`);
  }
  assert.match(intake, /never[^.]*CLARIFY[^.]*without/i, 'never CLARIFY without the prompt line');
  assert.match(intake, /session's agreements[^.]*author[^.]*teammates/i, 'the hierarchy');
});

test('the spec writer and the approver read Clarifications: <path> and respect the agreements', () => {
  const spec = read('factory/roles/spec-writer.md');
  assert.ok(spec.includes('Clarifications: <path>') && /agreements/i.test(spec));
  const approver = read('factory/roles/approver.md');
  assert.ok(approver.includes('Clarifications: <path>'));
  assert.match(approver, /contradict[^.]*deviation/i);
});

test('the engine serves skill/clarify.md with the loop for both providers', () => {
  const out = join(tempDir('eminzo-clarify-ref-'), 'dist');
  build({ out });
  const env = { ...process.env, EMINZO_DIST: out };
  delete env.EMINZO_ENGINE;
  const run = (...args) => spawnSync(process.execPath, [join(repo, 'cli/bin/eminzo.js'), ...args], { encoding: 'utf8', env });
  const shown = run('show', 'skill/clarify.md');
  assert.equal(shown.status, 0, shown.stderr);
  // Installed, the engine is the eminzo command: the served text says `eminzo job`, never the dev checkout's factory/bin/job.
  assert.equal(shown.stdout, engineCommands(read('factory/skill/clarify.md')));
  assert.match(shown.stdout, /eminzo job <id> clarify next/);
  assert.match(shown.stdout, /eminzo job <id> clarify skip/);
  assert.doesNotMatch(shown.stdout, /factory\/bin\/job/);
  assert.doesNotMatch(shown.stdout, /Nobody can answer/);
  assert.match(read('factory/skill/clarify.md'), /factory\/bin\/job <id> clarify next/, 'the source keeps the dev checkout path');
  for (const part of ['clarify next', 'clarify answer', 'AskUserQuestion', 'request_user_input', 'numbered', 'done', 'run', 'resume']) {
    assert.ok(shown.stdout.includes(part), `the reference mentions ${part}`);
  }
  assert.notEqual(run('show', 'skill/../lib/job.js').status, 0);
  assert.notEqual(run('show', 'skill/nope.md').status, 0);
});

test('AC-8: both skills carry the clarify rule and the trigger, and both agent adapters carry the CLARIFY token and the clarify step', () => {
  const [claude, codex] = [read(CLAUDE_SKILL), read(CODEX_SKILL)];
  assert.ok(markers(claude).includes('clarify') && markers(codex).includes('clarify'), 'both skills have <!-- rule: clarify -->');
  for (const skill of [claude, codex]) {
    assert.ok(skill.includes('`factory/skill/clarify.md`'), 'the trigger names the reference');
    assert.match(skill, /CLARIFY/);
    assert.match(engineCommands(skill.replace(/`factory\/skill\/clarify\.md`/g, '`eminzo show skill/clarify.md`')), /eminzo show skill\/clarify\.md/);
  }
  const intake = read('factory/roles/intake.md');
  for (const adapter of ['.claude/agents/eminzo-intake.md', '.codex/agents/eminzo-intake.toml']) {
    const text = read(adapter);
    assert.ok(text.includes('CLARIFY'), `${adapter} accepts the CLARIFY token`);
    assert.ok(text.includes('factory/roles/intake.md'), `${adapter} points to the intake role that holds the clarify step`);
  }
  assert.ok(intake.includes('CLARIFY'));
});
