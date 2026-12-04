// P6: the builder, approver and code-review roles carry the flaky-check rule, and build.md's `## Flaky`
// section is never read as a spec deviation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { deviatedACs, parseDeviations } from '../factory/lib/job.js';

const repo = fileURLToPath(new URL('..', import.meta.url));

test('AC-3: build.md with an empty or filled ## Flaky section is parsed like any other', () => {
  const flaky = '## Flaky\n- npm test -- a.test.js | timeout after 5s\nnode b.js | EADDRINUSE\n';
  for (const body of [
    `## Spec deviations\nNone\n\n## Flaky\n\n## Notes for the next round\n- x\n`,
    `## Spec deviations\nNone\n\n${flaky}\n## Notes for the next round\n- x\n`,
    `## Flaky\n\n## Spec deviations\nNone\n`,
    `## Flaky\n${flaky}\n## Spec deviations\nNone\n`,
  ]) {
    assert.deepEqual(parseDeviations(`STATUS: READY\n\n${body}`), []);
  }
  const text = `STATUS: READY\n\n## Spec deviations\nAC-2 | Design: a -> b (code round 1)\n\n${flaky}`;
  assert.deepEqual(deviatedACs(text), ['AC-2'], 'flaky lines are not read as deviations');
  // A level-3 heading stays inside the deviations section and is read as an invalid entry: why the role demands `## Flaky`.
  assert.equal(parseDeviations('## Spec deviations\nNone\n\n### Flaky\nnode b.js | EADDRINUSE\n').length, 2);
  assert.match(role('builder'), /exactly `## Flaky`/);
  assert.equal(parseDeviations(text).length, 1);
});

const role = (name) => readFileSync(join(repo, `factory/roles/${name}.md`), 'utf8');

test('AC-4: the builder, approver and code-review roles carry the rule', () => {
  const builder = role('builder');
  assert.match(builder, /at most 2 times per round/);
  assert.doesNotMatch(builder, /checks\.max_runs_per_round|cap reached/);
  assert.match(builder, /not in files of your diff[\s\S]*## Notes for the next round/);
  assert.match(builder, /## Flaky[\s\S]*`command \| error`/);
  assert.match(builder, /do not fix\s+it in this job/);
  assert.doesNotMatch(builder.match(/## Flaky[\s\S]{0,400}/)[0], /smoke/i);
  assert.match(role('approver'), /For the human[\s\S]*## Flaky/);
  assert.match(role('review-code'), /## Flaky[\s\S]*\[blocker\][\s\S]*diff touched/);
});

test('the added rule text avoids provider- and repo-specific words in all three roles', () => {
  for (const name of ['builder', 'approver', 'review-code']) {
    const text = role(name);
    const section = (text.match(/[^\n]*Flaky[\s\S]{0,300}/g) ?? []).join('\n');
    assert.ok(section.length > 0, name);
    assert.doesNotMatch(section, /smoke/i);
  }
});
