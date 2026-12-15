// PR 4.2: the pure plan of the shared learning branch: which record files it holds, the regenerated lessons section,
// and the suggestions of the pull request body. No git, no files.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseRecord, planLearnings, recordPath } from '../factory/lib/learnings.js';

/** A record in the shape `buildLearning` writes. */
function record({ id, issue = 41, date = '2026-12-06', outcome = 'merged', rounds = 1, gate = [], tests = [], reviews = [], lessons = [], used = [], impact = [] }) {
  const section = (title, items) => (items.length ? [`## ${title}`, ...items.map((i) => `- ${i}`)] : []);
  return [
    `# Learning: ${id}`,
    `Issue: ${issue === null ? 'none' : `#${issue}`} · Outcome: ${outcome} · Rounds: ${rounds} · Finished: ${date} · Engine: 0.4.0 · Guidance: none`,
    ...section('Gate', gate), ...section('Tests', tests), ...section('Reviews', reviews), ...section('Lessons', lessons),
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

// The gate trends read the `## Tests` lines of the records (what `buildLearning` writes): the gate time on normal load, the test lines added, the flaky rounds.
const timed = (id, seconds, { lines = 10, flaky = false, issue, date } = {}) => record({
  id, issue, date, tests: [`Test files: 1 added, 0 changed; test lines added: ${lines}`, `Gate on normal load: ${seconds}s (${seconds * 1000} ms)`, ...(flaky ? ['Gate flaky: round 1'] : [])],
});
const ids = (from, n) => Array.from({ length: n }, (_, i) => `${String(from + i).padStart(3, '0')}-j`);
const suggestionsOf = (...records) => planLearnings({ local: tree(...records), project: PROJECT }).suggestions;
const GROWTH = /^Gate slower: /;
const FLAKY = /^Gate passed only on a second run /;

test('parseRecord reads the gate time, the test lines, the issue and the flaky flag, and null or false for a record without them', () => {
  const p = parseRecord(timed('001-a', 63, { lines: 120, flaky: true, issue: 17 }));
  assert.deepEqual([p.gateMs, p.testLines, p.flaky, p.issue], [63000, 120, true, 17]);
  const old = parseRecord(record({ id: '002-b', issue: null }));
  assert.deepEqual([old.gateMs, old.testLines, old.flaky, old.issue], [null, null, false, null]);
  const lying = record({ id: '003-c', tests: ['Gate on normal load: 1m 0s (90000 ms)'] });
  assert.equal(parseRecord(lying).gateMs, 90000, 'when the text and the milliseconds disagree, the milliseconds win: the text is for people');
});

test('suite growth: the recent jobs against the ones before name the issues that added the most test lines; the text is stable', () => {
  const slow = (factor, tweak = () => ({})) => [
    ...ids(1, 8).map((id, i) => timed(id, 60, { issue: 100 + i })),
    ...ids(9, 8).map((id, i) => timed(id, 60 * factor, { issue: 200 + i, ...tweak(i) })),
  ];
  const lines = (i) => ({ lines: [5, 300, 20, 200, 1, 100, 50, 0][i] });
  const out = suggestionsOf(...slow(2, lines));
  assert.deepEqual(out, ['Gate slower: median 2m 0s over the last 8 jobs, 2x the 1m 0s of the 8 before. Most test lines added: issues 201, 203, 205 and 4 more. Is the suite growing faster than it pays back?']);
  assert.deepEqual(suggestionsOf(...slow(2, lines)), out, 'same records, same text');
  assert.deepEqual(suggestionsOf(...slow(1.4)), [], 'below 1.5 times it is noise');
  assert.equal(suggestionsOf(...slow(1.5)).length, 1, 'at 1.5 times it fires');
});

test('suite growth follows the finish date, not the job number', () => {
  const day = (n) => `2026-06-${String(n).padStart(2, '0')}`;
  // High numbers finished first (fast), low numbers finished last (slow): by number the order is the other way round.
  const records = [...ids(100, 8).map((id, i) => timed(id, 60, { date: day(1 + i) })), ...ids(1, 8).map((id, i) => timed(id, 180, { date: day(10 + i) }))];
  assert.match(suggestionsOf(...records)[0], /^Gate slower: median 3m 0s over the last 8 jobs, 3x the 1m 0s of the 8 before\./);
  const flipped = [...ids(100, 8).map((id, i) => timed(id, 180, { date: day(1 + i) })), ...ids(1, 8).map((id, i) => timed(id, 60, { date: day(10 + i) }))];
  assert.deepEqual(suggestionsOf(...flipped), [], 'the job numbers say slow came first; the dates say the gate got faster');
});

test('suite growth stays quiet with too few timed jobs in either window, and for records from before the Tests section', () => {
  const few = [...ids(1, 4).map((id) => timed(id, 60)), ...ids(5, 8).map((id) => timed(id, 600))];
  assert.deepEqual(suggestionsOf(...few), [], 'only 4 jobs before the recent window');
  assert.equal(suggestionsOf(...ids(1, 5).map((id) => timed(id, 60)), ...ids(6, 8).map((id) => timed(id, 600))).length, 1, 'exactly 5 before is enough');
  assert.deepEqual(suggestionsOf(...ids(1, 16).map((id) => record({ id }))), [], 'records without the fields are skipped');
});

test('repeated flaky gate: two jobs inside the newest 16 name themselves, one does not, old ones do not count', () => {
  const quiet = ids(1, 4).map((id) => timed(id, 60));
  assert.deepEqual(suggestionsOf(...quiet, timed('005-j', 60, { flaky: true, issue: 55 })), []);
  const out = suggestionsOf(...quiet, timed('005-j', 60, { flaky: true, issue: 55 }), timed('006-j', 60, { flaky: true, issue: 66 }));
  assert.deepEqual(out, ['Gate passed only on a second run in 2 recent jobs: issues 66, 55. Which test is flaky?']);
  const old = [timed('001-j', 60, { flaky: true }), timed('002-j', 60, { flaky: true }), ...ids(3, 16).map((id) => timed(id, 60))];
  assert.deepEqual(suggestionsOf(...old).filter((t) => FLAKY.test(t)), [], 'two flaky jobs a year ago and sixteen clean ones since');
  const many = ids(1, 16).map((id, i) => timed(id, 60, { flaky: i >= 8, issue: 300 + i }));
  assert.match(suggestionsOf(...many)[0], /^Gate passed only on a second run in 8 recent jobs: issues 315, 314, 313 and 5 more\. /);
});

test('the gate trends come after every other suggestion, so they never push one out of the list', () => {
  const failing = Array.from({ length: 10 }, (_, i) => record({ id: `${String(500 + i).padStart(3, '0')}-g`, gate: [`round 1: FAIL (step${i}: exit 1)`, `round 1: FAIL (step${i}: exit 1)`] }));
  const twin = failing.map((r) => r.replace(/^# Learning: (\S+)/, '# Learning: $1b'));
  const trend = [...ids(1, 8).map((id) => timed(id, 60)), ...ids(9, 8).map((id) => timed(id, 600, { flaky: true }))];
  const all = suggestionsOf(...failing, ...twin, ...trend);
  assert.equal(all.length, 10);
  assert.ok(all.every((t) => t.startsWith('The gate step')), 'ten earlier suggestions fill the list, the trends are the ones cut');
  const some = suggestionsOf(...failing.slice(0, 2), ...failing.slice(0, 2).map((r) => r.replace(/^# Learning: (\S+)/, '# Learning: $1b')), ...trend);
  assert.deepEqual(some.map((t) => t.split(' ').slice(0, 2).join(' ')), ['The gate', 'The gate', 'Gate slower:', 'Gate passed']);
});

test('worst case: three long job references and long durations still reach the pull request body whole', () => {
  const long = (n) => `${n}-add-the-cart-checkout-flow-with-a-long-name-${n}`;
  // Issue numbers are known: references are #<issue>.
  const recent = ids(1, 8).map((_, i) => timed(long(260 + i), 5025 + i, { lines: 100 + i, issue: 12000 + i, flaky: i < 6 }));
  const older = ids(9, 8).map((_, i) => timed(long(100 + i), 420, { issue: 11000 + i }));
  const body = prBody(planLearnings({ local: tree(...older, ...recent), project: PROJECT }));
  const growth = suggestionsOf(...older, ...recent).find((t) => GROWTH.test(t));
  const flaky = suggestionsOf(...older, ...recent).find((t) => FLAKY.test(t));
  assert.match(growth, /median 1h 23m over the last 8 jobs, 12x the 7m 0s of the 8 before\. Most test lines added: issues 12007, 12006, 12005 and 5 more\. Is the suite growing faster than it pays back\?$/);
  assert.ok(growth.length <= 200 && flaky.length <= 200, `${growth.length} and ${flaky.length} characters`);
  assert.ok(body.includes(`- ${growth}\n`) && body.includes(`- ${flaky}\n`), 'neither text is cut or changed by the sanitizer');
  assert.doesNotMatch(body.slice(body.indexOf('## Suggestions')), /#\d/, 'no suggestion creates a reference');
  // No issue number: the number the id starts with, from ids as long as real ones, and the longest durations.
  const bare = [...older, ...recent].map((r) => r.replace(/^Issue: #\d+/m, 'Issue: none'));
  for (const text of suggestionsOf(...bare)) assert.ok(text.length <= 200, text);
  const worst = suggestionsOf(...[...older, ...recent.map((r) => r.replace(/\(\d+ ms\)/, '(359999000 ms)'))].map((r) => r.replace(/^Issue: #\d+/m, 'Issue: none')));
  for (const text of worst) assert.ok(text.length <= 200, `${text.length}: ${text}`);
  assert.ok(prBody(planLearnings({ local: tree(...older, ...recent), project: PROJECT })).includes(growth));
});

test('a record already in the base tree wins over the local one: a base record written before the Tests line stays untimed', () => {
  const untimed = record({ id: '001-j' });
  const timedToo = timed('001-j', 60);
  const plan = planLearnings({ base: tree(untimed), local: tree(timedToo), project: PROJECT });
  assert.equal(plan.records[0].gateMs, null);
});
