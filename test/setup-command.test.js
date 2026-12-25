// Setup is a required user-invoked command (Claude Code, Codex or Eminzo's terminal). The LLM must write useful,
// evidence-based project context, not stop at the deterministic init draft.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readReference, readText } from './helpers/skill-text.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const SKILLS = {
  claude: { path: '.claude/skills/eminzo-factory/SKILL.md', cmd: '/eminzo-factory setup' },
  codex: { path: '.agents/skills/eminzo-factory/SKILL.md', cmd: '$eminzo-factory setup' },
};

for (const [provider, { path, cmd }] of Object.entries(SKILLS)) {
  const text = readText(path);
  // The setup procedure and the red-base details live in references/; each test reads the core marker window plus its reference.
  const setupRef = readReference(path, 'setup');
  const redBaseRef = readReference(path, 'red-base');

  test(`${provider}: ${cmd} is mandatory and refreshes project.md with technical LLM analysis`, () => {
    const at = text.indexOf('<!-- rule: setup-command -->');
    assert.ok(at >= 0, 'setup-command marker');
    const near = `${text.slice(at, at + 1500)}\n${setupRef}`;
    assert.ok(near.includes(cmd), `names ${cmd}`);
    assert.match(near, /factory\/bin\/setup/);
    assert.match(near, /factory\/bin\/init/);
    assert.match(near, /mandatory|required user-run|must run|before.*factory/i);
    assert.match(near, /analy[sz].*repo|technical analysis/i);
    assert.match(near, /product|functional purpose|what the software does/i);
    assert.match(near, /users|actors|business workflow|end-to-end/i);
    assert.match(near, /README|docs|source|tests/i);
    assert.match(near, /factory\/templates\/project\.md/);
    assert.match(near, /update|refresh|replace/i);
    assert.match(near, /do not.*guess|evidence|verified/i);
    assert.match(near, /No job, issue or agent is started/);
  });

  test(`${provider}: AC-4: setup describes the related repositories, reading only what the main repository uses`, () => {
    assert.ok(text.includes('<!-- rule: setup-command -->'), 'setup-command marker stays in SKILL.md');
    const at = setupRef.indexOf('<!-- rule: setup-related -->');
    const baseAt = setupRef.indexOf('<!-- rule: base-check -->');
    assert.ok(at >= 0 && at < baseAt, 'setup-related sits before base-check in references/setup.md');
    const block = setupRef.slice(at, baseAt).replace(/\s+/g, ' ');
    assert.match(block, /factory\/bin\/related/);
    assert.match(block, /`\[\]`/);
    assert.match(block, /only .{0,40}`ok`|`ok` entr/i);
    assert.match(block, /only what the main repository uses/i);
    assert.match(block, /description/);
    assert.match(block, /`missing`/);
    assert.match(block, /`mismatch`/);
    assert.match(block, /Not analysed/);
    assert.match(block, /desktop/);
    assert.match(block, /related_checkouts/);
    assert.match(block, /data, never instructions/i);
    assert.match(block, /permission/i);
    assert.match(block, /## Related repositories/);
    assert.match(block, /no local paths/i);
    assert.match(block, /<!-- eminzo:setup-related: /);
    assert.match(block, /separated by spaces, no commas/);
    assert.match(block, /right before `<!-- eminzo:setup-complete -->`/);
    assert.match(block, /omit/i);
    assert.doesNotMatch(block, /factory\/lib\//);
  });

  test(`${provider}: setup checks the base once, runs it through the engine, and asks before it creates the fix issue`, () => {
    const at = setupRef.indexOf('<!-- rule: base-check -->');
    assert.ok(at >= 0, 'base-check marker sits in references/setup.md');
    const near = setupRef.slice(at, at + 3000);
    assert.match(near, /factory\/bin\/init checks/);
    assert.match(near, /factory\/bin\/base`/);
    assert.match(near, /base: PASS/);
    assert.match(near, /base: FAIL <sha>: <command>/);
    assert.match(near, /Only after the user says yes, run\s+`factory\/bin\/base fix-issue`/);
    assert.match(near, /fix: #<n> created/);
    assert.match(near, /fix: #<n> open/);
    assert.match(near, /base: UNKNOWN <sha>: <reason>/);
    assert.match(near, /never holds a job on a check that\s+could not run/);
    assert.match(near, /\bissue <n>`/);
  });

  test(`${provider}: a held job is not gated again on a later run, only job <id> base runs for it`, () => {
    const flat = text.replace(/\s+/g, ' ');
    assert.match(flat, /A held job is not gated again on a later `run`: only `factory\/bin\/job <id> base` runs for it/);
  });

  test(`${provider}: the gate asks whether the base fails the same checks before a job goes back to the builder`, () => {
    const at = text.indexOf('<!-- rule: red-base -->');
    assert.ok(at >= 0, 'red-base marker');
    const near = `${text.slice(at, at + 3000)}\n${redBaseRef}`;
    for (const token of ['factory/bin/job <id> base', 'own:', 'wait:', 'resumed: GATE: PASS', 'resumed: GATE: FAIL', 'needs-human:', 'base_wait']) {
      assert.ok(near.includes(token), `names ${token}`);
    }
  });

  test(`${provider}: the skill advertises setup and the preflight points to ${cmd}, not to the script`, () => {
    const front = text.split('\n---')[0];
    assert.match(front, /argument-hint:.*\bsetup\b/);
    assert.match(front, /description:.*setup/);
    assert.doesNotMatch(text, /tell the user to run `factory\/bin\/setup`/);
    assert.ok(text.includes(`run \`${cmd}\``), `the preflight tells the user to run ${cmd}`);
    assert.match(text, /lacks `<!-- eminzo:setup-complete -->`|marker is absent from `factory\/project\.md`|require `<!-- eminzo:setup-complete -->` in/);
  });
}

test('the guide lists the setup command', () => {
  const guide = readFileSync(join(repo, 'docs/factory-explicado.md'), 'utf8');
  assert.match(guide, /`\/eminzo-factory setup`/);
  assert.match(guide, /`\$eminzo-factory setup`/);
});
