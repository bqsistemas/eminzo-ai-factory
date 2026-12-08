// The code reviewer reads the whole change, not a sample: every hunk of the diff it reviews, the body of each
// `[test]` criterion's test, and the edge cases a passing gate cannot show. It says what it left unread on a
// `Files not opened:` line. The engine checks none of these lines; approve keeps reading only the `[demo]`
// and `[inspect]` bullets of `## Criteria`, so a `[test]` bullet confirms nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { fixture, inconclusive } from './helpers/approve-fixture.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const flat = (rel) => read(rel).replace(/\s+/g, ' ');
const role = flat('factory/roles/review-code.md');

test('the code reviewer reads every hunk of the diff instead of sampling files', () => {
  assert.doesNotMatch(role, /open full files only where you need detail/);
  assert.match(role, /every hunk of the diff/);
});

test('a passing gate is not evidence for the review', () => {
  assert.match(role, /not evidence for it/);
  assert.match(role, /from what you read in the code/);
});

test('each [test] criterion gets a Criteria line from its test body, only for changed criteria in a repeat review', () => {
  assert.match(role, /Open each test, not just its name/);
  assert.match(role, /- AC-1 \[test\]: .* fails if /);
  assert.match(role, /in a repeat review only those whose code or test this round changed/);
});

test('edge cases name a failure halfway through, concurrent calls and volume', () => {
  for (const phrase of ['failure halfway through', 'concurrent calls', 'volume']) assert.ok(role.includes(phrase), phrase);
});

test('## Checks carries a Files not opened line, and the job folder is in the main checkout', () => {
  assert.match(read('factory/roles/review-code.md'), /## Checks\n`checks\.md`: <GATE line and test summary>\nFiles not opened: /);
  assert.match(role, /`Files not opened: none`/);
  assert.match(role, /job folder is in the main checkout, never in the worktree/);
});

test('the round docs describe how much the code reviewer reads', () => {
  const doc = flat('docs/how-a-round-runs.md');
  assert.match(doc, /every hunk of the diff/);
  assert.match(doc, /`## Checks` ends with `Files not opened:`/);
  assert.match(doc, /`approve` does not read these lines/);
});

const spec = (...acs) => `# Spec: Rename\n\n## Goal\nRename.\n\n## Design\n- \`src/label.js\`: the label\n\n## Acceptance criteria\n${acs.join('\n')}\n`;
const review = (...lines) => `VERDICT: PASS\n\n## Checks\n\`checks.md\`: GATE: PASS\nFiles not opened: none\n\n## Findings\nNo findings.\n\n## Criteria\n${lines.join('\n')}\n`;

test('a [test] bullet under ## Criteria confirms no inspect criterion: approve stays inconclusive until that one has its own bullet', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: the label text') });
  t.write('round-1/review-code.md', review('- AC-1 [test]: `test/label.test.js` "AC-1 renames" fails if `label()` keeps the old text, unlike AC-2'));
  inconclusive(t, /AC-2 \[inspect\] is not confirmed in review-code\.md/);
  t.write('round-1/review-code.md', review('- AC-1 [test]: `test/label.test.js` "AC-1 renames" fails if `label()` keeps the old text', '- AC-2 [inspect]: checked in the diff, the label reads "Save".'));
  assert.equal(t.run().stdout.trim(), 'approve');
});
