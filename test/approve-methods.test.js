// bin/approve and the verification methods: every `test` criterion rides on the gate (selfcheck made the branch name a test for it, and
// the gate passed); a `demo` or `inspect` criterion needs the reviewer's word that they checked it. The script cannot judge a missing
// confirmation, so it is inconclusive and the LLM approver decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fixture, inconclusive } from './helpers/approve-fixture.js';

const spec = (...acs) => `# Spec: Rename\n\n## Goal\nRename.\n\n## Design\n- \`src/label.js\`: the label\n\n## Acceptance criteria\n${acs.join('\n')}\n`;
const review = (...lines) => `VERDICT: PASS\n\n## Findings\nNone\n\n## Criteria\n${lines.join('\n')}\n`;

test('untagged criteria are test criteria: nothing to confirm, the job approves as before', () => {
  const t = fixture({ spec: spec('- AC-1: x', '- AC-2: y') });
  const res = t.run();
  assert.equal(res.stdout.trim(), 'approve', res.stdout + res.stderr);
});

test('an inspect criterion the code reviewer says they checked in the diff is confirmed', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: the label text') });
  t.write('round-1/review-code.md', review('- AC-2 [inspect]: checked in the diff, the label reads "Save".'));
  assert.equal(t.run().stdout.trim(), 'approve');
  assert.match(t.decision(), /^- \[x\] Every demo and inspect criterion is confirmed by a reviewer$/m);
});

test('an inspect criterion nobody confirmed makes the script inconclusive and names it', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: the label text') });
  inconclusive(t, /AC-2 \[inspect\] is not confirmed in review-code\.md/);
});

test('AC-2 is not confirmed by a line about AC-20', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: y') });
  t.write('round-1/review-code.md', review('- AC-20: not this one'));
  inconclusive(t, /AC-2 \[inspect\] is not confirmed/);
});

test('a demo criterion is confirmed by the UI lens when it is routed, not by the code lens', () => {
  const routed = { code: 'PASS', ui: 'PASS' };
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [demo]: the card has room'), verdicts: routed });
  t.write('round-1/review-code.md', review('- AC-2 [demo]: looks fine to me.'));
  inconclusive(t, /AC-2 \[demo\] is not confirmed in review-ui\.md/);
  t.write('round-1/review-ui.md', review('- AC-2 [demo]: confirmed at 390 px and 1440 px.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('a demo criterion is confirmed by the UX lens when only it is routed', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [demo]: the flow looks right'), verdicts: { code: 'PASS', ux: 'PASS' } });
  inconclusive(t, /AC-2 \[demo\] is not confirmed in review-ux\.md/);
  t.write('round-1/review-ux.md', review('- AC-2 [demo]: confirmed.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('without a UI or UX lens the code reviewer confirms a demo criterion', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [demo]: the card has room') });
  inconclusive(t, /AC-2 \[demo\] is not confirmed in review-code\.md/);
  t.write('round-1/review-code.md', review('- AC-2 [demo]: no UI lens was routed; checked the styles in the diff.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('a confirmation from an older round does not count: the current round must confirm', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: y'), job: { round: 2 } });
  t.write('round-2/checks.md', 'GATE: PASS\n');
  t.write('round-1/review-code.md', review('- AC-2 [inspect]: checked in the diff.'));
  inconclusive(t, /AC-2 \[inspect\] is not confirmed in review-code\.md/);
  t.write('round-2/review-code.md', review('- AC-2 [inspect]: checked in the diff.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('only a bullet under ## Criteria confirms: a quoted spec, a finding or another section does not', () => {
  const t = fixture({ spec: spec('- AC-1 [test]: x', '- AC-2 [inspect]: y') });
  t.write('round-1/review-code.md', 'VERDICT: PASS\n\n## Findings\n- [minor] `a.js:1`: AC-2 is not verified\n\n## Notes\n> - AC-2 [inspect]: y (quoted from the spec)\n- AC-2 [inspect]: in notes\n');
  inconclusive(t, /AC-2 \[inspect\] is not confirmed/);
  t.write('round-1/review-code.md', 'VERDICT: PASS\n\n## Criteria\nAC-2 [inspect] checked, without a bullet\n');
  inconclusive(t, /AC-2 \[inspect\] is not confirmed/);
  t.write('round-1/review-code.md', review('- AC-2 [inspect]: checked in the diff.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});

test('lane xs: the criteria of intake ## Scope are read the same way', () => {
  const scope = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: xs\n\n## Scope\n- `src/label.js`: the label\n- AC-1 [inspect]: the label text\n';
  const t = fixture({ spec: null, intake: scope, job: { lane: 'xs' } });
  inconclusive(t, /AC-1 \[inspect\] is not confirmed in review-code\.md/);
});

test('a bullet outside Acceptance criteria that names AC-1 does not hide its [demo] method (job 333)', () => {
  const text = '# Spec: Rename\n\n## Design\n- `src/label.js`: the label\n\n## Assumptions\n- **AC-1 y AC-2 son `[demo]` por decisi\u00f3n del desarrollador.** Evidencia: captura.\n\n## Acceptance criteria\n- AC-1 [demo]: the card has room\n- AC-2 [test]: y\n';
  const t = fixture({ spec: text });
  inconclusive(t, /AC-1 \[demo\] is not confirmed in review-code\.md/);
  t.write('round-1/review-code.md', review('- AC-1 [demo]: no UI lens was routed; checked the styles in the diff.'));
  assert.equal(t.run().stdout.trim(), 'approve');
});
