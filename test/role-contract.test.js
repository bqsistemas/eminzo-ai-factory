// Golden list of the tokens and headings each role tells its agent to write.
// The engine and the desktop parse these byte for byte: a role rewrite may change the prose
// around them, never them. B2 rules (summary sentence, [blocker] proof) are pinned below too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const role = (name) => readFileSync(join(repo, 'factory/roles', `${name}.md`), 'utf8');

/** Every literal must appear in the role exactly as written. */
const GOLDEN = {
  intake: [
    'ACCEPT\nRISK: low\nSURFACES: ui\nRESCOPED: no\nSIZE: xs\n',
    '## Scope', '## Questions', '## Reason', '## Reclassify',
    '`ACCEPT`, `NEEDS-INFO` or `REJECT`', 'Line 5 is `xs`, `s`, `m` or `l`.',
    '- AC-1 [test]: Given ..., when ..., then ...', 'Lane request: xs',
  ],
  'spec-writer': [
    '# Spec: <title>', '## Goal', '## Scope', '## Assumptions', '## Design', '## Acceptance criteria', '## Risks',
    '## Reclassify', '- AC-1 [test]: Given ..., when ..., then ...',
    '- Surfaces: <ui|security|interaction>, ...',
  ],
  builder: [
    'STATUS: READY', 'STATUS: BLOCKED', '## Changes', '## Acceptance criteria', '## Checks', '## Review responses',
    '## Spec deviations', '## PR', '## Commits', '## Flaky', '## Notes for the next round',
    '## Files that change', '## Order of work', '## Risks', '## Proof',
    '`command | error`', 'VISUAL: PASS', 'selfcheck: ok',
  ],
  'review-code': ['VERDICT: PASS', 'VERDICT: CHANGES', '## Checks', '## Findings', '## Notes', '- [blocker] `path:line`', '- [minor] `path:line`'],
  'review-security': ['VERDICT: PASS', 'VERDICT: CHANGES', '## Findings', '## Notes', '- [blocker] `path:line`', '- [minor] `path:line`'],
  'review-ui': ['VERDICT: PASS', 'VERDICT: CHANGES', '## Findings', '## Notes', '- [blocker][design] `path:line`', '- [minor][ux] `path:line`'],
  'review-ux': ['VERDICT: PASS', 'VERDICT: CHANGES', '## Findings', '## Notes', '- [blocker][ux] `path:line`', '- [minor][ux] `path:line`'],
  approver: [
    'ESCALATE\n', '`APPROVE` or `ESCALATE`', '## Checks', '## Accepted deviations', '## Lessons', '## For the human',
    '`command | error`', '`VERDICT: PASS`', '`GATE: PASS`', '## Spec deviations',
  ],
};

for (const [name, tokens] of Object.entries(GOLDEN)) {
  test(`golden: ${name}.md keeps every token and heading the engine parses`, () => {
    const text = role(name);
    for (const token of tokens) assert.ok(text.includes(token), `${name}.md lost ${JSON.stringify(token)}`);
  });
}

// The roles ask for the tests a criterion needs at the cheapest level, never one test per criterion.
test('roles prove a criterion at the lowest level, reuse and clean up, and the reviewer tags test findings', () => {
  const flat = (name) => role(name).replace(/\s+/g, ' ');
  for (const name of ['intake', 'spec-writer', 'builder']) {
    assert.match(flat(name), /one test may prove several criteria/i, name);
    assert.doesNotMatch(flat(name), /one automated test each|Each one gets one automated test|write one test and put/, name);
  }
  assert.match(flat('spec-writer'), /As few acceptance criteria as deliver the request, at most 8/);
  assert.match(flat('spec-writer'), /name the existing test file the builder should extend/);
  const builder = flat('builder');
  assert.match(builder, /cheapest level/);
  assert.match(builder, /`## Testing` section of `factory\/project\.md`/);
  assert.match(builder, /extend it/);
  assert.match(builder, /a line you add or change/);
  assert.match(builder, /removes what it creates[^.]*also when it fails/);
  const review = flat('review-code');
  assert.doesNotMatch(review, /harmless/);
  assert.match(review, /\[minor\]\[test\]/);
  assert.match(review, /- AC-1 \[test\]: unit, `<test file>`/);
});
