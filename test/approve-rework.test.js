// Issue 96: a conflict that only touches factory/project.md goes back to the builder (`rework`), any other conflict still escalates.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, ID } from './helpers/approve-fixture.js';

const PROJECT = 'factory/project.md';
const BASE = { 'src/label.js': 'a\n', 'package.json': '{"name":"x","dependencies":{}}\n', [PROJECT]: '# Project\n\n- base entry\n' };
const side = (text) => `# Project\n\n- base entry\n- ${text}\n`;
const jobOf = (t) => JSON.parse(readFileSync(join(t.root, 'factory/jobs', ID, 'job.json'), 'utf8'));
const run = (t) => {
  const res = t.run();
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};

test('AC-1: a conflict only on factory/project.md is `rework`, with the reason, no decision.md and exit 0', () => {
  const t = fixture({ base: BASE, branch: { [PROJECT]: side('from the branch') }, main: { [PROJECT]: side('from main') } });
  const out = run(t);
  assert.equal(out, 'rework: only factory/project.md conflicts with origin/main: merge origin/main into the branch and resolve it');
  assert.equal(t.decision(), null, 'rework writes no decision.md');
});

test('AC-2: the rework is recorded in job.json for the engine, with round and reviewed head', () => {
  const t = fixture({ base: BASE, branch: { [PROJECT]: side('from the branch') }, main: { [PROJECT]: side('from main') } });
  run(t);
  const rec = jobOf(t).approval_rework;
  assert.equal(rec.round, 1);
  assert.equal(rec.reason, 'only factory/project.md conflicts with origin/main: merge origin/main into the branch and resolve it');
  assert.ok(rec.head && rec.at);
});

test('AC-3: a conflict on a code file still escalates', () => {
  const t = fixture({ base: BASE, branch: { 'src/label.js': 'b\n' }, main: { 'src/label.js': 'c\n' } });
  const out = run(t);
  assert.match(out, /^escalate: .*conflicts with origin\/main/);
  assert.match(t.decision(), /^ESCALATE/);
  assert.equal(jobOf(t).approval_rework, undefined);
});

test('AC-4: project.md plus a code file conflicting escalates', () => {
  const t = fixture({
    base: BASE,
    branch: { [PROJECT]: side('from the branch'), 'src/label.js': 'b\n' },
    main: { [PROJECT]: side('from main'), 'src/label.js': 'c\n' },
  });
  assert.match(run(t), /^escalate: /);
  assert.match(t.decision(), /^ESCALATE/);
});

test('AC-5: a clean merge behaves as before', () => {
  const t = fixture({ base: BASE, branch: { 'src/label.js': 'b\n' }, main: { [PROJECT]: side('from main') } });
  assert.equal(run(t), 'approve');
  assert.match(t.decision(), /^APPROVE/);
});

test('AC-6: with no round left the project.md-only conflict escalates instead of asking for rework', () => {
  const t = fixture({ base: BASE, branch: { [PROJECT]: side('from the branch') }, main: { [PROJECT]: side('from main') }, job: { round: 1, max_rounds: 1 } });
  assert.match(run(t), /^escalate: /);
  assert.match(t.decision(), /^ESCALATE/);
});

test('AC-7: lane xs keeps escalating (it has no further round)', () => {
  const t = fixture({ base: BASE, branch: { [PROJECT]: side('from the branch') }, main: { [PROJECT]: side('from main') }, job: { lane: 'xs' } });
  assert.match(run(t), /^escalate: /);
});
