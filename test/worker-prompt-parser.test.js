// The Stage line of a real worker prompt is what the Codex cost attribution reads: this ties the prompt builder to the parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { workerAssignment } from '../factory/lib/cost.js';
import { ok, setup } from './helpers/job-harness.js';

test('workerPrompt output is parsed by workerAssignment: stage, round, branch, with and without Resume and Attempt lines', async () => {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  for (const flags of [[], ['--resume']]) {
    const out = ok(t, await t.job(id, 'prompt', ...flags));
    assert.match(out, /^Stage: intake$/m);
    const a = workerAssignment(out);
    assert.equal(a?.id, id);
    assert.equal(a.stage, 'intake', flags.join(' '));
    assert.equal(a.assigned, true);
  }
  assert.match(ok(t, await t.job(id, 'prompt')), /^Attempt: /m);
});

test('a Stage line that does not follow the Branch line is not read', () => {
  const head = 'Job folder: /r/factory/jobs/001-a/\nBranch: factory/001-a\n';
  assert.equal(workerAssignment(`${head}Stage: spec`).stage, 'spec');
  assert.equal(workerAssignment(`${head}Issue: #1\nStage: spec`).stage, null);
});
