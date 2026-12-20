// A fix is verified with the proof that found the problem: the builder re-runs every finding's proof and records it in
// `## Review responses`; a reviewer's suggested fix has to pass the reviewer's own proof before it is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const role = (name) => readFileSync(join(repo, 'factory/roles', `${name}.md`), 'utf8');

test('the builder re-runs the proof of every finding after the fix and records the result in Review responses', () => {
  const text = role('builder');
  assert.match(text, /re-run (its|that|the) proof/i);
  assert.match(text, /`## Review responses`/);
  assert.match(text, /proof still fails[^\n]*not done/i);
});

test('every reviewer checks that a suggested fix passes its own proof before writing it', () => {
  for (const name of ['review-code', 'review-security', 'review-ui', 'review-ux']) {
    assert.match(role(name), /suggested fix[^\n]*(passes|pass)[^\n]*proof/i, `${name}.md`);
  }
});
