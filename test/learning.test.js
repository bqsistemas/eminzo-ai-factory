// The learning record: a pure function of a job's job.json and file texts (factory/lib/learning.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLearning, MAX_RECORD_LINES } from '../factory/lib/learning.js';
import { parseRecord } from '../factory/lib/learnings.js';

const job = (extra = {}) => ({
  id: '041-cart-on-server', issue: 41, stage: 'merged', round: 2, finished: '2026-12-06T10:11:12.000Z', engine_version: '0.4.0',
  guidance: { sha: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b', ref: 'origin/main', fetched: true, at: '2026-12-05T00:00:00.000Z' }, ...extra,
});

const CHECKS_FAIL = [
  'GATE: FAIL', '', '## Steps', '',
  '| Step | Result |', '| --- | --- |',
  '| Checks (full mode) | exit 1 in 3s |', '| Protected tests | none changed |', '| Working tree | clean |', '',
  '## Log', '',
].join('\n');

const files = () => ({
  'spec.md': '# Spec\n\n## Guidance conflicts\nNone\n\n## Product map impact\n- Checkout: the checkout has 2 steps (was 3).\n',
  'build.md': 'STATUS: READY\n\n## Guidance used\n- ADR-007 Cart lives on the server\n\n## Spec deviations\nNone\n',
  'round-1/checks.md': CHECKS_FAIL,
  'round-1/gate-fail-1.md': CHECKS_FAIL,
  'round-1/review-code.md': 'VERDICT: CHANGES\n\n- [blocker] src/cart.ts:12 the cart is read from localStorage\n- [minor] naming\n',
  'round-1/review-security.md': 'VERDICT: PASS\n',
  'round-2/checks.md': 'GATE: PASS\n',
  'round-2/review-code.md': 'VERDICT: PASS\n',
  'decision.md': 'APPROVE\n\n## Lessons\n- Use the project logger, not console.log.\n',
});

test('a 2-round job with a gate fail and a CHANGES review', () => {
  const out = buildLearning({ job: job(), files: files() });
  assert.equal(out, [
    '# Learning: 041-cart-on-server',
    'Issue: #41 · Outcome: merged · Rounds: 2 · Finished: 2026-12-06 · Engine: 0.4.0 · Guidance: 1a2b3c4d5e6f',
    '## Gate',
    '- round 1: FAIL (retry 1: Checks (full mode): exit 1 in 3s)',
    '- round 1: FAIL (Checks (full mode): exit 1 in 3s)',
    '## Reviews',
    '- round 1 code: CHANGES. [blocker] src/cart.ts:12 the cart is read from localStorage',
    '## Lessons',
    '- Use the project logger, not console.log.',
    '## Guidance used',
    '- ADR-007 Cart lives on the server',
    '## Guidance conflicts',
    '- None',
    '## Spec deviations',
    '- None',
    '## Product map impact',
    '- Checkout: the checkout has 2 steps (was 3).',
    '',
  ].join('\n'));
});

test('an xs job has no spec, reviews or guidance: only what exists is written', () => {
  const out = buildLearning({
    job: job({ lane: 'xs', round: 1, guidance: undefined, engine_version: undefined }),
    files: { 'build.md': 'STATUS: READY\n\n## Spec deviations\nNone\n', 'round-1/checks.md': 'GATE: PASS\n' },
  });
  assert.equal(out, [
    '# Learning: 041-cart-on-server',
    'Issue: #41 · Outcome: merged · Rounds: 1 · Finished: 2026-12-06 · Engine: unknown · Guidance: none',
    '## Spec deviations',
    '- None',
    '',
  ].join('\n'));
});

test('a job rejected before build tolerates every missing file', () => {
  const out = buildLearning({ job: job({ stage: 'rejected', round: 0, issue: undefined, finished: undefined, guidance: undefined }), files: {} });
  assert.equal(out, '# Learning: 041-cart-on-server\nIssue: none · Outcome: rejected · Rounds: 0 · Finished: unknown · Engine: 0.4.0 · Guidance: none\n');
});

test('an old job with no guidance section anywhere omits the guidance sections', () => {
  const f = files();
  f['build.md'] = 'STATUS: READY\n';
  f['spec.md'] = '# Spec\n';
  const out = buildLearning({ job: job({ guidance: undefined }), files: f });
  assert.match(out, /Guidance: none/);
  for (const title of ['Guidance used', 'Guidance conflicts', 'Spec deviations', 'Product map impact']) assert.ok(!out.includes(`## ${title}`), title);
});

test('empty sections are omitted', () => {
  const f = files();
  f['decision.md'] = 'APPROVE\n\n## Lessons\nNone\n';
  f['round-1/review-code.md'] = 'VERDICT: PASS\n';
  f['round-1/checks.md'] = 'GATE: PASS\n';
  delete f['round-1/gate-fail-1.md'];
  const out = buildLearning({ job: job(), files: f });
  assert.ok(!out.includes('## Lessons'));
  assert.ok(!out.includes('## Reviews'));
  assert.ok(!out.includes('## Gate'));
});

test('the same input gives the same output and the date comes from job.finished', () => {
  const a = buildLearning({ job: job(), files: files() });
  const b = buildLearning({ job: job(), files: files() });
  assert.equal(a, b);
  assert.match(buildLearning({ job: job({ finished: '2027-01-02T03:04:05.000Z' }), files: files() }), /Finished: 2027-01-02 /);
});

test('every line is one line: backticks, controls, links, comments and long text are cleaned', () => {
  const f = files();
  f['round-1/review-code.md'] = `VERDICT: CHANGES\n- [blocker] src/a.ts:1 use \`x\` <b>bold</b> [link](http://e.x) \u0007bell\ttab ${'y'.repeat(400)}\n`;
  f['build.md'] = 'STATUS: READY\n\n## Guidance used\n- <!-- hidden --> ADR-001\u0000 with\u001b[31m escape\n- # heading text\n';
  const out = buildLearning({ job: job(), files: f });
  assert.ok(!/[`<>\u0000-\u0008\u000b-\u001f]/.test(out.replace(/\n/g, '')), 'no backticks, angle brackets or control characters');
  assert.ok(!out.includes('http://e.x'));
  assert.ok(!out.includes('hidden'));
  for (const line of out.trimEnd().split('\n')) assert.ok(line.length <= 160, `${line.length}: ${line.slice(0, 40)}`);
  assert.match(out, /- round 1 code: CHANGES\. \[blocker\] src\/a\.ts:1 use x/);
  assert.match(out, /- ADR-001 with/);
  assert.match(out, /- heading text/);
});

test('a lesson that sanitizeLesson drops stays out of the record', () => {
  const f = files();
  f['decision.md'] = 'APPROVE\n\n## Lessons\n- Use `logger`.\n- Plain lesson.\n';
  const out = buildLearning({ job: job(), files: f });
  assert.match(out, /- Plain lesson\./);
  assert.ok(!out.includes('logger'));
});

test('the record is at most 40 lines and the oldest rounds go first', () => {
  const f = files();
  const many = {};
  for (let n = 1; n <= 12; n += 1) {
    many[`round-${n}/checks.md`] = CHECKS_FAIL;
    many[`round-${n}/review-code.md`] = `VERDICT: CHANGES\n- [blocker] src/f${n}.ts:1 problem ${n}\n`;
    many[`round-${n}/review-ux.md`] = `VERDICT: CHANGES\n- [blocker] src/u${n}.ts:1 ux ${n}\n`;
  }
  const out = buildLearning({ job: job({ round: 12 }), files: { ...f, ...many } });
  const lines = out.trimEnd().split('\n');
  assert.ok(lines.length <= MAX_RECORD_LINES, `${lines.length} lines`);
  assert.equal(MAX_RECORD_LINES, 40);
  assert.match(out, /round 12 code/);
  assert.ok(!out.includes('round 1 code'), 'round 1 was dropped first');
  assert.match(out, /## Lessons/);
  assert.match(out, /## Product map impact/);
});

test('with no rounds left to drop the cap still holds', () => {
  const f = files();
  f['build.md'] = `## Guidance used\n${Array.from({ length: 60 }, (_, i) => `- guide ${i}`).join('\n')}\n`;
  const lines = buildLearning({ job: job(), files: f }).trimEnd().split('\n');
  assert.ok(lines.length <= 40);
  assert.ok(lines.every((l, i) => !l.startsWith('## ') || !(lines[i + 1] ?? '## ').startsWith('## ')), 'no heading without items');
});

test('mentions, issue references and bare URLs cannot notify or link anyone', () => {
  const f = files();
  f['round-1/review-code.md'] = 'VERDICT: CHANGES\n- [blocker] @alice and @org/team broke #123, see https://evil.example/path?q=1 and http://x.test\n';
  f['decision.md'] = 'APPROVE\n\n## Lessons\n- Ask @bob about #45 at https://docs.example/a.\n';
  const out = buildLearning({ job: job(), files: f });
  assert.ok(!/@\w/.test(out), 'no @ before a word character');
  assert.ok(!/#\d/.test(out.replace(/^Issue: #41/m, '')), 'no # before a digit (the header issue aside)');
  assert.ok(!/https?:\/\//.test(out), 'no scheme');
  assert.match(out, /alice/);
  assert.match(out, /evil\.example/);
  assert.ok(!out.includes('/path'), 'only the host is kept');
});

test('a link whose target has parentheses leaves no stray text', () => {
  const f = files();
  f['round-1/review-code.md'] = 'VERDICT: CHANGES\n- [blocker] see [the doc](http://a.test/x_(y)) now\n';
  const out = buildLearning({ job: job(), files: f });
  assert.match(out, /see the doc now/);
});

test('truncation never splits a surrogate pair', () => {
  const f = files();
  f['round-1/review-code.md'] = `VERDICT: CHANGES\n- [blocker] x${'😀'.repeat(200)}\n`;
  const out = buildLearning({ job: job(), files: f });
  const line = out.split('\n').find((l) => l.includes('😀'));
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(line), 'no lone surrogate');
  assert.ok([...line].length <= 160);
});

test('a several-repository job reports each repository gate, prefixed with its name', () => {
  const f = files();
  f['round-1/checks.md'] = 'GATE: FAIL\n';
  f['round-1/checks-pagos-api.md'] = CHECKS_FAIL;
  f['round-1/checks-tienda-web.md'] = 'GATE: PASS\n';
  f['round-1/gate-fail-1.md'] = 'GATE: FAIL\n';
  f['round-1/gate-fail-1-pagos-api.md'] = CHECKS_FAIL;
  f['round-1/gate-fail-1.visual.md'] = 'not a gate report\n';
  const out = buildLearning({ job: job(), files: f });
  assert.match(out, /- round 1 pagos-api: FAIL \(retry 1: Checks \(full mode\): exit 1 in 3s\)/);
  assert.match(out, /- round 1 pagos-api: FAIL \(Checks \(full mode\): exit 1 in 3s\)/);
  assert.ok(!out.includes('tienda-web'), 'a passing repository is not listed');
  assert.ok(!out.includes('not a gate report'));
});

test('a job that measured its tests and gates gets a short Tests section, inside the caps; a job that did not has none', () => {
  const runs = [
    { round: 1, k: 0, where: 'gate', result: 'FAIL', span_ms: 857000, load: 0.5, flaky: false, timed_out: false },
    { round: 1, k: 1, where: 'gate', result: 'PASS', span_ms: 542000, load: 0.5, flaky: true, timed_out: false },
    { round: 2, k: 0, where: 'gate', result: 'PASS', span_ms: 61000, load: null, flaky: false, timed_out: false },
    { round: 2, k: 0, where: 'merge', result: 'FAIL', span_ms: 1800000, load: null, flaky: false, timed_out: true },
  ];
  const out = buildLearning({ job: job({ tests: { files_added: 2, files_changed: 1, lines_added: 120 }, gate_runs: runs }), files: files() });
  assert.match(out, /\n## Tests\n- Test files: 2 added, 1 changed; test lines added: 120\n- Gate durations: round 2: merge 30m 0s, 1m 1s; round 1: 9m 2s, 14m 17s\n- Gate on normal load: 1m 1s \(61000 ms\)\n- Gate flaky: round 1; gate timed out: round 2\n/);
  assert.ok(out.split('\n').length <= MAX_RECORD_LINES + 1);
  for (const line of out.trimEnd().split('\n')) assert.ok(line.length <= 160, line);
  assert.ok(!buildLearning({ job: job(), files: files() }).includes('## Tests'));
  const clean = buildLearning({ job: job({ gate_runs: [runs[2]] }), files: files() });
  assert.match(clean, /## Tests\n- Gate durations: round 2: 1m 1s\n- Gate on normal load: 1m 1s \(61000 ms\)\n/);
  assert.doesNotMatch(clean, /Gate flaky|timed out|Test files/);
  assert.doesNotMatch(buildLearning({ job: job({ gate_runs: [{ ...runs[2], load: 3 }] }), files: files() }), /Gate on normal load/, 'a busy gate gives no trend line');
  const back = parseRecord(out);
  assert.deepEqual([back.gateMs, back.testLines, back.flaky], [61000, 120, true], 'parseRecord reads the trend numbers back');
  assert.deepEqual([parseRecord(clean).gateMs, parseRecord(clean).testLines, parseRecord(clean).flaky], [61000, null, false]);
});
