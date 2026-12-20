// Spine test (protected in factory/config.json): factory/bin/job, the only writer
// of job.json. Every test builds a throwaway FACTORY_ROOT: a git repo with a bare
// `origin`, a fixture checks.sh, and a fake `gh` that logs its arguments and keeps
// issue/PR state in a JSON file.
// Part of the job scenarios, split by scenario (D2): spec deviations are free text that never block a transition.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { specDeviations } from '../factory/lib/job.js';
import { setup, ok, INTAKE } from './helpers/job-harness.js';
import { ready } from './helpers/ship.js';

// Every test builds its own FACTORY_ROOT, so they run concurrently.
describe('factory/bin/job', { concurrency: true }, () => {
  const startRound = async (t, id, round, checks = 'GATE: PASS\n') => {
    t.write(id, `round-${round}/checks.md`, checks);
    ok(t, await t.job(id, 'to', 'review'));
  };

  const verdictFiles = (t, id, round, verdicts) => {
    for (const [lens, v] of Object.entries(verdicts)) t.write(id, `round-${round}/review-${lens}.md`, `VERDICT: ${v}\n`);
  };

  // Intake with ui and interaction routes code, ux and ui; with security it adds security.
  async function accepted(t, surfaces) {
    t.issue(7, { title: 'Header abbreviate' });
    const id = ok(t, await t.job('new', '7'));
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', surfaces));
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
    t.pr(31, `factory/${id}`);
    ready(t, id);
    ok(t, await t.job(id, 'to', 'gate'));
    return id;
  }

  test('AC-3: job-040 conflict. R1 ui CHANGES, R2 builder deviates because of ui, code PASS, ui PASS: reaches approve in round 2', async () => {
    const t = setup();
    const id = await accepted(t, 'ui, interaction');
    await startRound(t, id, 1);
    verdictFiles(t, id, 1, { code: 'PASS', ux: 'PASS' });
    t.write(id, 'round-1/review-ui.md', 'VERDICT: CHANGES\n\n## Findings\n- [blocker] `src/header.css:3`: AC-2: the long label overflows at 360px -> shorten it\n');
    ok(t, await t.job(id, 'to', 'build'));
    t.write(id, 'build.md', [
      'STATUS: READY', '', '# Build (round 2)', '',
      '## Spec deviations',
      'AC-2: the header shows "N/A" instead of "Unavailable", because the ui review of round 1 found the long label overflowing at 360px', '',
      '## PR', '#31', '',
    ].join('\n'));
    ready(t, id);
    ok(t, await t.job(id, 'to', 'gate')); // a free-text deviation never blocks: the reviewers and the approver judge it
    await startRound(t, id, 2);
    assert.deepEqual(Object.keys(t.json(id).reviews).sort(), ['code', 'ui']);
    // The deviation was forced by ui and the Goal still holds, so code does not block on it.
    verdictFiles(t, id, 2, { code: 'PASS', ui: 'PASS' });
    ok(t, await t.job(id, 'to', 'approve'));
    const job = t.json(id);
    assert.equal(job.stage, 'approve');
    assert.equal(job.round, 2);
    assert.deepEqual(job.reviews, { code: 'PASS', ui: 'PASS' });
    assert.deepEqual(job.carried, { ux: { verdict: 'PASS', round: 1 } });
  });

  test('specDeviations: free-text lines of the section, sub-headings included; None, blanks and a Flaky sub-heading add nothing; no section is null', () => {
    const at = (body) => specDeviations(`STATUS: READY\n\n${body}\n\n## PR\n#31\n`);
    assert.deepEqual(at('## Spec deviations\nNone'), []);
    assert.deepEqual(at('## Spec deviations\n- **None.**'), [], 'list markers and bold around None');
    assert.equal(at('# Build\n\nno section here'), null, 'no section is not "no deviations"');
    assert.deepEqual(at('### SPEC DEVIATIONS (round 2):\n\nThe header shows N/A\n- `AC-3` reads the cache first'), ['The header shows N/A', 'AC-3 reads the cache first']);
    assert.deepEqual(at('## Spec deviations\nNone\n\n### Flaky\nnode b.js | EADDRINUSE'), [], 'a Flaky sub-heading and its lines are skipped');
    assert.deepEqual(at('## Spec deviations\n### Goal change\nThe feature now does Y'), ['The feature now does Y'], 'a sub-heading never hides a deviation');
    assert.deepEqual(at('## Spec deviations\n#### Round 2\nX moved'), ['X moved']);
    assert.deepEqual(at('## Spec deviations\n### **Flaky**\nnode b.js | x\n### Goal\nY'), ['Y'], 'the skip ends at the next sub-heading');
    assert.deepEqual(at('## Spec deviations\n```\n## Not a heading\nAC-1 moved\n```\nNone'), ['AC-1 moved'], 'a heading inside a fence does not end it');
  });

  test('job <id> amend is gone: the spec writer has no amend mode and the deviations are never settled by the engine', async () => {
    const t = setup();
    const id = await accepted(t, 'none');
    const res = await t.job(id, 'amend');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /usage/i);
  });
  // --- review hardening: prompt lines, carried reruns, unrouted lenses, head failures ---
});
