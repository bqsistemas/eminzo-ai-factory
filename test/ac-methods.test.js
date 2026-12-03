// How an acceptance criterion declares its verification method: `- AC-1 [test]: Given ..., when ..., then ...`.
// Methods: test, demo, inspect. No tag means test, so old specs, xs scopes and existing jobs keep working.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { METHODS, acCriteria, acMethods, acNumbers, specCriteriaLines } from '../factory/lib/selfcheck.js';

const methodsOf = (lines) => Object.fromEntries(acCriteria(lines).map((c) => [c.n, c.method]));

test('the methods are test, demo and inspect', () => {
  assert.deepEqual([...METHODS], ['test', 'demo', 'inspect']);
});

test('a criterion without a tag is a test criterion (old specs keep working)', () => {
  const lines = ['- AC-1: Given a, when b, then c.', '- AC-2: Given a, when b, then c.'];
  assert.deepEqual(methodsOf(lines), { 1: 'test', 2: 'test' });
  assert.deepEqual(acNumbers(lines), [1, 2]);
});

test('every list form carries the tag: dash, star, numbered, table row, bold and backtick ids', () => {
  const lines = [
    '- AC-1 [test]: Given a, when b, then c.',
    '* AC-2 [demo]: The card has more space.',
    '1. AC-3 [inspect]: The README names the flag.',
    '2) AC-4 [demo]: Colors follow the theme.',
    '| AC-5 [inspect] | The label reads "Save" |',
    '- **AC-6 [test]**: Given a, when b, then c.',
    '- **AC-7** [inspect]: The comment is accurate.',
    '- `AC-8 [demo]`: The header is aligned.',
    '- `AC-9` [test]: Given a, when b, then c.',
  ];
  assert.deepEqual(methodsOf(lines), { 1: 'test', 2: 'demo', 3: 'inspect', 4: 'demo', 5: 'inspect', 6: 'test', 7: 'inspect', 8: 'demo', 9: 'test' });
  assert.deepEqual(acNumbers(lines), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('the tag is case-insensitive and tolerates spaces inside the brackets', () => {
  assert.deepEqual(methodsOf(['- AC-1 [Demo]: x', '- AC-2 [ INSPECT ]: x', '- AC-3  [test] : x']), { 1: 'demo', 2: 'inspect', 3: 'test' });
});

test('a tag on a list of ids applies to each (AC-1, AC-2 [demo] and AC-3..AC-4 [inspect])', () => {
  const lines = ['- AC-1, AC-2 [demo]: x', '- AC-3..AC-5 [inspect]: y', '- AC-6 and 7 [test]: z'];
  assert.deepEqual(methodsOf(lines), { 1: 'demo', 2: 'demo', 3: 'inspect', 4: 'inspect', 5: 'inspect', 6: 'test', 7: 'test' });
});

test('a tag-looking text later in the line is not the criterion tag', () => {
  assert.deepEqual(methodsOf(['- AC-1: Given a [demo] mode, when b, then c.']), { 1: 'test' });
});

test('a tag that is not a method is ignored and the criterion stays test (the strictest), whatever it is', () => {
  for (const tag of ['[x]', '[ ]', '[WIP]', '[manual]', '[done]', '[ x ]']) {
    assert.deepEqual(methodsOf([`- AC-1 ${tag}: x`]), { 1: 'test' }, tag);
  }
  assert.deepEqual(acCriteria(['- AC-1 [WIP]: x']), [{ n: 1, method: 'test' }]);
});

test('the first line of an AC number wins when it appears twice', () => {
  assert.deepEqual(methodsOf(['- AC-1 [demo]: x', '- AC-1 [inspect]: y']), { 1: 'demo' });
});

test('acNumbers is exactly what it was for tagged and untagged lines alike', () => {
  assert.deepEqual(acNumbers(['# Spec', '- AC-2: a', '- AC-1 [demo]: b', 'prose AC-9', '  - AC-3: nested']), [2, 1, 3]);
});

test('acMethods maps each number to its method', () => {
  assert.deepEqual([...acMethods(['- AC-1: a', '- AC-2 [demo]: b'])], [[1, 'test'], [2, 'demo']]);
});

test('specCriteriaLines keeps only the Acceptance criteria section, with the ### repository sub-headings of a multi-repo spec', () => {
  const text = '# Spec\n\n## Notes\n- AC-9: not here\n\n## Acceptance criteria\n### api\n- AC-1 [demo]: a\n### web\n- AC-2: b\n\n## Risks\n- AC-8: no\n';
  const lines = specCriteriaLines(text);
  assert.ok(lines.includes('### web'));
  assert.deepEqual(acNumbers(lines), [1, 2]);
});

test('specCriteriaLines returns the whole text when the spec has no Acceptance criteria section (legacy)', () => {
  assert.deepEqual(acNumbers(specCriteriaLines('# Spec\n\n- AC-1: a\n- AC-2: b\n')), [1, 2]);
});
