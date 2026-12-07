// bin/approve and the spec's `Skills:` line: when the job has pinned guidance, every routed review of the round must
// account for every skill the spec names, with a `Skills read:` or `Skills skipped:` line. A review that leaves one out
// makes the script inconclusive (the LLM approver judges it); no skills, no guidance and lane xs keep today's result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { fixture, inconclusive } from './helpers/approve-fixture.js';
import { specSkills, reviewSkills } from '../factory/lib/guidance.js';

const spec = (skills) => `# Spec: Rename\n\n## Goal\nRename.\n\n## Design\n- \`src/label.js\`: the label\n${skills === null ? '' : `${skills}\n`}\n## Acceptance criteria\n- AC-1: x\n`;
const review = (...lines) => `VERDICT: PASS\n\n## Findings\nNone\n\n## Skills\n${lines.join('\n')}\n`;
const GUIDED = { guidance: { commit: 'abc' } };

test('specSkills reads the Skills line: names, backticks, commas, none, and no line', () => {
  assert.deepEqual(specSkills(spec('Skills: checkout-ux, `lint`, deploy.')), ['checkout-ux', 'lint', 'deploy']);
  assert.deepEqual(specSkills(spec('- **Skills:** `a`,`b`')), ['a', 'b']);
  assert.deepEqual(specSkills(spec('Skills: none')), []);
  assert.deepEqual(specSkills(spec(null)), []);
});

test('specSkills splits on top-level commas only and ignores parenthesized text and code fences', () => {
  assert.deepEqual(specSkills(spec('Skills: lint (see x, y), Deploy')), ['lint', 'Deploy']);
  assert.deepEqual(specSkills(spec('```\nSkills: fenced\n```\nSkills: real')), ['real']);
  assert.deepEqual(specSkills('# Spec\n\n## Goal\nSkills: not-here\n\n## Design\nx\n'), []);
});

test('reviewSkills collects the names on Skills read and Skills skipped lines, not the reasons', () => {
  const names = reviewSkills(review('Skills read: a, `b`', 'Skills skipped: c (no UI here, like d), e (not mine)', 'Skills skipped: f (x)'));
  assert.deepEqual([...names].sort(), ['a', 'b', 'c', 'e', 'f']);
  assert.equal(reviewSkills(review('Skills read: none', 'Skills skipped: none')).size, 0);
});

test('reviewSkills: a name is its leading token, with nested parentheses or a reason without parentheses', () => {
  assert.deepEqual([...reviewSkills(review('Skills skipped: lint (uses foo (bar) baz), deploy - not relevant; ship: n/a'))].sort(), ['deploy', 'lint', 'ship']);
});

test('reviewSkills: case is ignored and a path form is the skill name', () => {
  assert.deepEqual([...reviewSkills(review('Skills read: Lint, `.claude/skills/Deploy/SKILL.md`', 'Skills skipped: skills/ship (x)'))].sort(), ['deploy', 'lint', 'ship']);
  assert.deepEqual(specSkills(spec('Skills: .agents/skills/lint/SKILL.md, Deploy')), ['lint', 'Deploy']);
});

test('reviewSkills reads only the ## Skills section: a quoted line in Findings or a code fence never counts', () => {
  const text = 'VERDICT: PASS\n\n## Findings\n- [minor] `a.js:1`: Skills read: lint is not here\nSkills skipped: lint (quoted)\n\n## Skills\n```\nSkills read: fenced\n```\nSkills read: real\n\n## Notes\nSkills read: later\n';
  assert.deepEqual([...reviewSkills(text)], ['real']);
});

test('AC-4: a routed review that leaves out a skill on the spec line makes approve inconclusive and names the file and the skill', () => {
  const t = fixture({ spec: spec('Skills: lint, deploy'), job: GUIDED });
  t.write('round-1/review-code.md', review('Skills read: lint', 'Skills skipped: none'));
  inconclusive(t, /review-code\.md does not account for the skill\(s\) deploy \(Skills read: or Skills skipped:\)/);
});

test('AC-4: a review with no Skills lines at all is inconclusive too', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: GUIDED });
  inconclusive(t, /review-code\.md does not account for the skill\(s\) lint/);
});

test('every routed lens is checked, each against its own file', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: GUIDED, verdicts: { code: 'PASS', ui: 'PASS' } });
  t.write('round-1/review-code.md', review('Skills read: lint', 'Skills skipped: none'));
  inconclusive(t, /review-ui\.md does not account for the skill\(s\) lint/);
  t.write('round-1/review-ui.md', review('Skills read: none', 'Skills skipped: lint (no UI in it)'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('a review of an older round does not count', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: { ...GUIDED, round: 2 } });
  t.write('round-2/checks.md', 'GATE: PASS\n');
  t.write('round-2/review-code.md', 'VERDICT: PASS\n');
  t.write('round-1/review-code.md', review('Skills read: lint'));
  inconclusive(t, /review-code\.md does not account for the skill\(s\) lint/);
  t.write('round-2/review-code.md', review('Skills read: lint', 'Skills skipped: none'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('AC-5: Skills: none gives today\'s result', () => {
  const t = fixture({ spec: spec('Skills: none'), job: GUIDED });
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('AC-5: a spec without a Skills line gives today\'s result', () => {
  const t = fixture({ spec: spec(null), job: GUIDED });
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('AC-5: a job without pinned guidance gives today\'s result', () => {
  const t = fixture({ spec: spec('Skills: lint') });
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('AC-5: the xs lane gives today\'s result', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: { ...GUIDED, lane: 'xs' } });
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('a satisfied check shows in the decision checks', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: GUIDED });
  t.write('round-1/review-code.md', review('Skills read: lint', 'Skills skipped: none'));
  assert.equal(t.run().stdout.trim(), 'approve');
  assert.match(t.decision(), /^- \[x\] Every routed review accounts for the spec's skills$/m);
});

test('the approver role says how to judge a skills reason', () => {
  const text = readFileSync(new URL('../factory/roles/approver.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  assert.match(text, /does not account for the skill\(s\)" means a review lacks a `Skills read:` or `Skills skipped:` entry/);
});

test('a lens carried from an earlier round is judged by that round\'s review file', () => {
  const t = fixture({ spec: spec('Skills: lint'), job: { ...GUIDED, round: 2 }, verdicts: { code: 'PASS', ui: 'PASS' } });
  t.write('round-2/checks.md', 'GATE: PASS\n');
  t.write('round-2/review-code.md', review('Skills read: lint', 'Skills skipped: none'));
  t.write('round-1/review-ui.md', review('Skills read: lint', 'Skills skipped: none'));
  rmSync(join(t.root, 'factory/jobs/012-rename-label/round-2/review-ui.md'), { force: true });
  assert.equal(t.run().stdout.trim(), 'approve');
  t.write('round-1/review-ui.md', review('Skills read: none', 'Skills skipped: none'));
  rmSync(join(t.root, 'factory/jobs/012-rename-label/decision.md'), { force: true }); // the real script drops it when the job enters approve
  inconclusive(t, /round-1\/review-ui\.md does not account for the skill\(s\) lint/);
});
