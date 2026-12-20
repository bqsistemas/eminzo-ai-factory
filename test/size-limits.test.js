// Size limits for what a runtime reads on every run: the orchestrator skills, their references and the roles.
// The limits are a ratchet: a file may shrink freely, and growing past its limit fails here on purpose.
// To raise one, first ask whether the new text is read on every run (it belongs in a reference, with a
// "Read `references/X.md` when" trigger) or is enforced by the engine (then print it from the engine, do not repeat it);
// only then raise the number in this file, in the same commit, and say why in the message.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readReference, referenceFiles } from './helpers/skill-text.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const words = (text) => text.trim().split(/\s+/).length;
const TOKENS_PER_WORD = 1.35; // the same estimate the plan uses; no tokenizer dependency

const SKILL_MAX_TOKENS = 5000;
const REFERENCE_MAX_WORDS = 1200;
// factory/roles/<role>.md: the current size rounded up to the next 50 words.
const ROLE_MAX_WORDS = {
  approver: 1300, builder: 3850, intake: 1500, 'review-code': 1900, 'review-security': 950,
  'review-ui': 2100, 'review-ux': 1150, 'spec-writer': 2250, worker: 300,
};

for (const skill of ['.claude/skills/eminzo-factory/SKILL.md', '.agents/skills/eminzo-factory/SKILL.md']) {
  test(`${skill} stays under ${SKILL_MAX_TOKENS} tokens (words x ${TOKENS_PER_WORD})`, () => {
    const tokens = Math.ceil(words(readFileSync(join(repo, skill), 'utf8')) * TOKENS_PER_WORD);
    assert.ok(tokens < SKILL_MAX_TOKENS, `${skill} is about ${tokens} tokens (limit ${SKILL_MAX_TOKENS}): move a rare case to references/ with a "Read \`references/X.md\` when" trigger, or drop what the engine already enforces`);
  });

  test(`every reference of ${skill} stays under ${REFERENCE_MAX_WORDS} words`, () => {
    for (const name of referenceFiles(skill)) {
      const count = words(readReference(skill, name));
      assert.ok(count <= REFERENCE_MAX_WORDS, `references/${name}.md has ${count} words (limit ${REFERENCE_MAX_WORDS}): split it by trigger`);
    }
  });
}

test('every role file stays within its ratchet, and every role has one', () => {
  const roles = readdirSync(join(repo, 'factory/roles')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
  assert.deepEqual(roles, Object.keys(ROLE_MAX_WORDS).sort(), 'a new or removed role needs an entry in ROLE_MAX_WORDS');
  for (const role of roles) {
    const count = words(readFileSync(join(repo, 'factory/roles', `${role}.md`), 'utf8'));
    assert.ok(count <= ROLE_MAX_WORDS[role], `factory/roles/${role}.md has ${count} words (limit ${ROLE_MAX_WORDS[role]}): shorten it, or raise ROLE_MAX_WORDS in test/size-limits.test.js with a reason`);
  }
});
