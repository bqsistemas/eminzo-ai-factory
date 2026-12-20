// The orchestrator skills keep rare cases in references/<case>.md next to SKILL.md. Tests that pin skill text read the
// combined text through test/helpers/skill-text.js, so a rule keeps its meaning wherever it lives.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { readReference, readSkill, referenceFiles, skillDir } from './helpers/skill-text.js';
import { tempDir } from './helpers/tmp.js';

function fixture() {
  const root = tempDir('eminzo-skill-text-');
  mkdirSync(join(root, '.claude/skills/s/references'), { recursive: true });
  mkdirSync(join(root, '.agents/skills/s'), { recursive: true });
  writeFileSync(join(root, '.claude/skills/s/SKILL.md'), 'core\n');
  writeFileSync(join(root, '.claude/skills/s/references/b.md'), 'second\n');
  writeFileSync(join(root, '.claude/skills/s/references/a.md'), 'first\n');
  writeFileSync(join(root, '.agents/skills/s/SKILL.md'), 'bare\n');
  return root;
}

test('readSkill returns SKILL.md followed by its references in name order', () => {
  const root = fixture();
  assert.equal(readSkill('.claude/skills/s/SKILL.md', root), 'core\n\nfirst\n\nsecond\n');
});

test('a skill with no references folder reads as its SKILL.md alone', () => {
  const root = fixture();
  assert.equal(readSkill('.agents/skills/s/SKILL.md', root), 'bare\n');
  assert.deepEqual(referenceFiles('.agents/skills/s/SKILL.md', root), []);
});

test('readReference reads one reference and fails loudly when it is missing', () => {
  const root = fixture();
  assert.equal(readReference('.claude/skills/s/SKILL.md', 'a', root), 'first\n');
  assert.throws(() => readReference('.claude/skills/s/SKILL.md', 'missing', root), /missing/);
  assert.equal(skillDir('.claude/skills/s/SKILL.md'), '.claude/skills/s');
});
