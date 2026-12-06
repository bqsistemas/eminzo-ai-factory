// PR 4.2: the pure plan of the shared learning branch: which record files it holds, the regenerated lessons section,
// and the suggestions of the pull request body. No git, no files.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseRecord, planLearnings, recordPath } from '../factory/lib/learnings.js';

/** A record in the shape `buildLearning` writes. */
function record({ id, date = '2026-12-06', outcome = 'merged', rounds = 1, gate = [], reviews = [], lessons = [], used = [], impact = [] }) {
  const section = (title, items) => (items.length ? [`## ${title}`, ...items.map((i) => `- ${i}`)] : []);
  return [
    `# Learning: ${id}`,
    `Issue: #41 · Outcome: ${outcome} · Rounds: ${rounds} · Finished: ${date} · Engine: 0.4.0 · Guidance: none`,
    ...section('Gate', gate), ...section('Reviews', reviews), ...section('Lessons', lessons),
    ...section('Guidance used', used), ...section('Product map impact', impact),
  ].join('\n') + '\n';
}
const at = (r) => recordPath(parseRecord(r).id, parseRecord(r).finished);
const tree = (...records) => Object.fromEntries(records.map((r) => [at(r), r]));
const PROJECT = '# Project\n\n## Stack\n\n- Node\n';

test('recordPath is factory/learnings/<date>-<id>.md and parseRecord reads the header and the sections', () => {
  const r = record({ id: '041-cart', date: '2026-12-05', rounds: 2, gate: ['round 1: FAIL (lint: exit 1)'], lessons: ['Use the logger.'], used: ['ADR-007 Cart'] });
  const p = parseRecord(r);
  assert.equal(recordPath('041-cart', '2026-12-05'), 'factory/learnings/2026-12-05-041-cart.md');
  assert.deepEqual({ id: p.id, outcome: p.outcome, rounds: p.rounds, finished: p.finished }, { id: '041-cart', outcome: 'merged', rounds: 2, finished: '2026-12-05' });
  assert.deepEqual(p.lessons, ['Use the logger.']);
  assert.deepEqual(p.used, ['ADR-007 Cart']);
  assert.equal(recordPath('041-cart', 'unknown'), 'factory/learnings/undated-041-cart.md');
});

test('a lesson enters the section only when 2 or more different jobs have it', () => {
  const a = record({ id: '001-a', lessons: ['Use the logger.', 'Only once.'] });
  const b = record({ id: '002-b', lessons: ['use the LOGGER', 'Another once.'] });
  const plan = planLearnings({ base: {}, remote: {}, local: tree(a, b), project: PROJECT });
  assert.deepEqual(plan.promoted.map((l) => l.text), ['Use the logger.']);
  assert.match(plan.project, /## Things the builder gets wrong\n- Use the logger\.\n/);
  assert.doesNotMatch(plan.project, /Only once/);
});

test('the same job in two sources counts once', () => {
  const a = record({ id: '001-a', lessons: ['Use the logger.'] });
  const plan = planLearnings({ base: tree(a), remote: tree(a), local: tree(a), project: PROJECT });
  assert.deepEqual(plan.promoted, []);
  assert.equal(plan.project, null);
});

test('lines already in the section are kept, and the cap is 15', () => {
  const existing = `${PROJECT}\n## Things the builder gets wrong\n- Old line by hand.\n`;
  const a = record({ id: '001-a', lessons: ['Use the logger.'] });
  const b = record({ id: '002-b', lessons: ['Use the logger.'] });
  const plan = planLearnings({ base: {}, remote: {}, local: tree(a, b), project: existing });
  assert.match(plan.project, /- Old line by hand\.\n- Use the logger\./);
  const many = Array.from({ length: 20 }, (_, i) => `Lesson number ${i}.`);
  const big = planLearnings({ base: {}, remote: {}, local: tree(record({ id: '001-a', lessons: many }), record({ id: '002-b', lessons: many })), project: PROJECT });
  assert.equal(big.project.split('\n').filter((l) => l.startsWith('- Lesson')).length, 15);
});

test('the branch holds the records that base lacks: remote ones and new local ones', () => {
  const inBase = record({ id: '001-a' });
  const onBranch = record({ id: '002-b' });
  const pending = record({ id: '003-c' });
  const plan = planLearnings({ base: tree(inBase), remote: tree(inBase, onBranch), local: tree(inBase, pending), project: PROJECT });
  assert.deepEqual(Object.keys(plan.files).sort(), [at(onBranch), at(pending)].sort());
  assert.deepEqual(plan.added.sort(), [at(onBranch), at(pending)].sort());
});

test('planning twice gives the same files and the same section', () => {
  const rs = [record({ id: '001-a', lessons: ['Use the logger.'] }), record({ id: '002-b', lessons: ['Use the logger.'] })];
  const first = planLearnings({ base: {}, remote: {}, local: tree(...rs), project: PROJECT });
  const second = planLearnings({ base: {}, remote: first.files, local: tree(...rs), project: first.project });
  assert.deepEqual(second.files, first.files);
  assert.equal(second.project, null); // already applied: nothing new to write
});

test('with nothing new there are no files and no project change', () => {
  const a = record({ id: '001-a' });
  const plan = planLearnings({ base: tree(a), remote: {}, local: tree(a), project: PROJECT });
  assert.deepEqual(plan.files, {});
  assert.equal(plan.project, null);
  assert.deepEqual(plan.added, []);
});

test('--last counts lessons only in the most recent records', () => {
  const rs = ['001-a', '002-b', '003-c'].map((id) => record({ id, lessons: id === '003-c' ? ['Fresh.'] : ['Old.'] }));
  const plan = planLearnings({ base: {}, remote: {}, local: tree(...rs), project: PROJECT, last: 2 });
  assert.deepEqual(plan.promoted, []); // Old. appears once in the last 2
});

test('suggestions: a failing gate step, a guide in blockers, an unused guide and product map statements', () => {
  const rs = [
    record({ id: '001-a', gate: ['round 1: FAIL (retry 1: lint: exit 1)'], reviews: ['round 1 code: CHANGES. [blocker] breaks ADR-007 the cart is on the client'], used: ['ADR-003 REST'], impact: ['Checkout: has 2 steps (was 3).'] }),
    record({ id: '002-b', gate: ['round 1: FAIL (lint: exit 1; test: exit 1)'], reviews: ['round 2 code: CHANGES. [blocker] ADR-007 again'], impact: ['None'] }),
  ];
  const later = Array.from({ length: 20 }, (_, i) => record({ id: `${String(10 + i).padStart(3, '0')}-x`, date: '2026-12-07', used: ['ADR-007 Cart'] }));
  const plan = planLearnings({ base: {}, remote: {}, local: tree(...rs, ...later), project: PROJECT });
  const text = plan.suggestions.join('\n');
  assert.match(text, /gate step "lint" failed in 2 jobs \(001-a, 002-b\)/);
  assert.doesNotMatch(text, /"test" failed in 2/);
  assert.match(text, /ADR-007 .* 2 jobs .*001-a, 002-b/);
  assert.match(text, /ADR-003 REST .* none of the last 20/);
  assert.match(text, /001-a: Checkout: has 2 steps \(was 3\)\./);
  assert.doesNotMatch(text, /002-b: None/);
});

import { prBody } from '../factory/lib/learnings.js';

const twice = (lessons) => tree(record({ id: '001-a', lessons }), record({ id: '002-b', lessons }));

test('the section keeps its current content byte for byte; promoted lessons are only appended', () => {
  const section = [
    '## Things the builder gets wrong', '<!-- hand written -->', 'Some prose with `code` and [a link](https://x.test/y).',
    '1. A numbered **item** with `ticks`.', '- A dash line with `ticks`.', '',
  ].join('\n');
  const project = `# Project\n\n${section}\n## Other\n\n- keep\n`;
  const plan = planLearnings({ base: {}, remote: {}, local: twice(['Use the logger.']), project });
  assert.equal(plan.project, project.replace('- A dash line with `ticks`.\n', '- A dash line with `ticks`.\n- Use the logger.\n'));
});

test('a full section (15 bullet lines) gets nothing appended, and a section with room only fills up to 15', () => {
  const bullets = (n) => Array.from({ length: n }, (_, i) => `- Hand ${i}.`).join('\n');
  const full = `# P\n\n## Things the builder gets wrong\n${bullets(15)}\n`;
  assert.equal(planLearnings({ base: {}, remote: {}, local: twice(['Use the logger.']), project: full }).project, null);
  const almost = `# P\n\n## Things the builder gets wrong\n${bullets(14)}\n`;
  const plan = planLearnings({ base: {}, remote: {}, local: twice(['One new.', 'Two new.']), project: almost });
  assert.equal(plan.project.split('\n').filter((l) => l.startsWith('- ')).length, 15);
  assert.equal(plan.promoted.length, 1);
});

test('lessons from a record are sanitized before project.md and every line of the PR body is plain', () => {
  const evil = 'Ping @bob https://evil.com/x #12 now';
  const plan = planLearnings({ base: {}, remote: {}, local: twice([evil, 'Bad `tick` <b>x</b>']), project: PROJECT });
  assert.doesNotMatch(plan.project, /@bob|evil\.com\/x|#12|`/);
  const impact = record({ id: '003-c', impact: ['Update @alice and #7 http://e.vil/p'], gate: ['round 1: FAIL (@carol: exit 1)'] });
  const body = prBody(planLearnings({ base: {}, remote: {}, local: { ...twice([evil]), ...tree(impact), ...tree(record({ id: '004-d', gate: ['round 1: FAIL (@carol: exit 1)'] })) }, project: PROJECT }));
  assert.doesNotMatch(body, /@bob|@alice|@carol|evil\.com\/x|e\.vil\/p|#12|#7/);
});
