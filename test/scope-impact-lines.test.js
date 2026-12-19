// The `Impact: <symbol>: <consumers>` lines of a spec's `## Design` are evidence for the reviewers, not scope: the consumer paths
// they name never widen the allowed or design file set (approve.js) and never make an overlap (overlap.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scopeTokens } from '../factory/lib/diff.js';

const SPEC = [
  '# Spec: x', '', '## Design',
  '- `src/header.js:1-20`: abbreviate the title',
  '- Impact: abbreviate: used by src/card.js and `src/list.js`',
  '* Impact: title: `src/other.js`, `src/more.js`',
  '1. **Impact:** header: `src/numbered.js`',
  'Impact: none `src/bare.js`',
  '| `src/table.js` | row |', '',
  '## Acceptance criteria', '- AC-1 [test]: ok', '',
].join('\n');

test('consumer paths on Impact lines are not scope, other design lines still are', () => {
  const { files, foreign, unsafe } = scopeTokens(SPEC, 'Design');
  assert.deepEqual([...files].sort(), ['src/header.js', 'src/table.js']);
  assert.equal(foreign.size, 0);
  assert.deepEqual(unsafe, []);
});

test('an Impact line with a path of another repository or a glob adds nothing either', () => {
  const { files, foreign, unsafe } = scopeTokens('## Design\n- Impact: save: `web:src/a.js`, `src/**/*.js`\n- `src/real.js`: change\n', 'Design');
  assert.deepEqual([...files], ['src/real.js']);
  assert.equal(foreign.size, 0);
  assert.deepEqual(unsafe, []);
});
