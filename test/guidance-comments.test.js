// guidanceConflicts drops HTML comments from the Guidance conflicts section before it reads the lines. An unclosed `<!--` stays as text (the safe side: it still counts as a conflict), and text a removal joins together is never rescanned.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { guidanceConflicts } from '../factory/lib/guidance.js';

const spec = (body) => `# Spec: x\n\n## Goal\nDo it.\n\n## Guidance conflicts\n${body}\n\n## Acceptance criteria\n- AC-1: it works.\n`;

test('a section that holds only an HTML comment has no conflict', () => {
  assert.deepEqual(guidanceConflicts(spec('<!-- list the ADRs the request breaks -->')), []);
});

test('a comment inside a line is removed, the rest of the line stays', () => {
  assert.deepEqual(guidanceConflicts(spec('- ADR-1 x <!-- note --> y')), ['ADR-1 x  y']);
});

test('a comment that spans several lines is removed', () => {
  assert.deepEqual(guidanceConflicts(spec('<!-- first\nsecond\nthird -->\n- ADR-2 breaks')), ['ADR-2 breaks']);
});

test('an unclosed comment stays as text and still counts as a conflict', () => {
  assert.deepEqual(guidanceConflicts(spec('<!-- ADR-0001 breaks')), ['<!-- ADR-0001 breaks']);
  assert.deepEqual(guidanceConflicts(spec('- <!-- a --> ok\n<!-- ADR-0001 breaks')), ['ok', '<!-- ADR-0001 breaks']);
});

test('text joined by a removal is not rescanned', () => {
  assert.deepEqual(guidanceConflicts(spec('<!<!---->-- ADR')), ['<!-- ADR']);
});

test('a comment closes at the first --> after its opener', () => {
  assert.deepEqual(guidanceConflicts(spec('<!--> a --> b')), ['b']);
  assert.deepEqual(guidanceConflicts(spec('<!-- a --> b --> c')), ['b --> c']);
});
