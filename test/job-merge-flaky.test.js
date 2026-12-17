// A gate that passes only on a second run never lets the factory merge: `to merging` runs a real gate whose checks fail on their first run
// and pass on their second, with auto_merge on, and the job parks at awaiting-merge with the reason, no `pr merge`, and the `Flaky:` line in
// merge-checks.md. Several repositories: the entry survives a reused report, so a later attempt still leaves the merge to a person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { setup, approved, ok, noMerge } from './helpers/job-merge-harness.js';
import { ID, ok as okSync } from './helpers/repos-job.js';
import { atApprove } from './helpers/repos-merge.js';

const REASON = 'the gate passed only on a second run';
// Fails (exit 3) on the first run after the marker is missing, passes afterwards; the marker lives outside every worktree.
const FLAKY = '#!/bin/sh\nif [ -f "$FACTORY_ROOT/../seen" ]; then exit 0; fi\ntouch "$FACTORY_ROOT/../seen"\necho "first run boom"\nexit 3\n';

test('single repository: a merge gate that passes only on a second run leaves the merge to a person, with auto_merge on', async () => {
  const t = setup();
  const id = await approved(t); // branch behind main: the sync brings changes, so the merge runs a real gate
  writeFileSync(join(t.root, 'factory/checks.sh'), FLAKY);
  assert.equal(ok(t, await t.job(id, 'to', 'merging')), `${id} awaiting-merge`);
  const job = t.json(id);
  assert.equal(job.stage, 'awaiting-merge');
  assert.ok(job.person_merge.includes(REASON), JSON.stringify(job.person_merge));
  assert.ok(job.gate_flaky.some((f) => f.where === 'merge' && f.first_exit === 3));
  assert.ok(job.gate_runs.some((r) => r.where === 'merge' && r.result === 'PASS' && r.flaky === true), 'the merge-time gate is recorded');
  assert.ok(noMerge(t), 'the factory never merges it');
  assert.match(t.read(id, 'merge-checks.md'), /^Flaky: first run failed \(exit 3\), second run passed$/m);
  assert.match(t.calls().filter(({ args }) => args[0] === 'pr' && args[1] === 'comment').map((c) => c.body).join('\n'), /passed only on a second run/);
});

// The retry in these two tests is synthetic: after a stop the job is `needs-human` (parked_from merging) and no transition leads from there
// back to approve (`to build` starts a new round). The invariant is still worth pinning for a crash between the gate and the save, a
// hand-edited stage and any future retry path: a merge-time gate that passed only on a second run is never forgotten within its round.
test('several repositories: the merge-time flaky entry survives a later clean gate, so a later attempt still leaves the merge to a person', () => {
  const t = atApprove({ autoMerge: true });
  writeFileSync(join(t.root, 'factory/checks.sh'), FLAKY); // changed checks: the main repository runs a real gate at the merge
  const patchFail = (message) => t.fake.setState((s) => { s.fail = message ? { 'pr ready 1 --repo acme/api': message } : {}; });
  const retry = () => t.patch((j) => { j.stage = 'approve'; delete j.note; delete j.parked_from; });

  patchFail('boom'); // attempt 1: the gate passes on its second run, then `gh pr ready` of the api PR stops the merge (only that one: the escalation itself must still work)
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} needs-human`);
  assert.ok(t.json().gate_flaky.some((f) => f.where === 'merge'));
  assert.match(t.read('merge-checks.md'), /^Flaky:/m);

  retry(); // attempt 2: the previous report carries Flaky, so it is not reused: the gate runs again (clean now) and its report has no Flaky line
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} needs-human`);
  assert.doesNotMatch(t.read('merge-checks-tienda-web.md'), /gate is reused/, 'a flaky report is never reused');
  assert.doesNotMatch(t.read('merge-checks.md'), /^Flaky:/m);
  assert.ok(t.json().gate_flaky.some((f) => f.where === 'merge'), 'the entry is not forgotten by a later clean gate of the same round');

  patchFail(null); // attempt 3: nothing stops it any more
  retry();
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.ok(t.json().person_merge.includes(REASON), JSON.stringify(t.json().person_merge));
  assert.equal(t.calls('merge').length, 0, 'the factory merged nothing');
});

test('the main repository turn: a merge-time flaky pass posts the person-merge comment on the main PR', () => {
  const t = atApprove({ autoMerge: true });
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`); // clean gate: nothing leaves the merge to a person yet
  assert.deepEqual(t.json().person_merge ?? [], []);
  t.setState('api', 'MERGED');
  t.setState('docs', 'MERGED');
  writeFileSync(join(t.root, 'factory/checks.sh'), FLAKY); // changed checks: the main repository's turn runs a real gate
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.ok(t.json().person_merge.includes(REASON), JSON.stringify(t.json().person_merge));
  assert.match(t.prs('acme/tienda-web')[0].comments.map((c) => c.body).join('\n'), /passed only on a second run/);
  assert.equal(t.calls('merge').length, 0);
});

test('several repositories: a flaky pass recorded when another repository fails is not reused by the next attempt', () => {
  const t = atApprove({ autoMerge: true });
  writeFileSync(join(t.root, 'factory/checks.sh'), FLAKY); // main: passes only on its second run
  const apiChecks = join(t.checkout('api'), 'factory/checks.sh');
  writeFileSync(apiChecks, '#!/bin/sh\nexit 3\n'); // api: fails, so the merge stops in the same attempt
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} needs-human`);
  assert.match(t.json().note, /post-sync checks/);
  assert.ok(t.json().gate_flaky.some((f) => f.where === 'merge'), 'recorded at the stop, before the pass check');
  assert.match(t.read('merge-checks-tienda-web.md'), /^Flaky:/m);

  writeFileSync(apiChecks, '#!/bin/sh\nexit 0\n'); // attempt 2: api passes now
  t.patch((j) => { j.stage = 'approve'; delete j.note; delete j.parked_from; });
  assert.equal(okSync(t.job(ID, 'to', 'merging')), `${ID} awaiting-merge`);
  assert.doesNotMatch(t.read('merge-checks-tienda-web.md'), /gate is reused/, 'a flaky report is never the evidence for a merge');
  assert.ok(t.json().person_merge.includes(REASON), JSON.stringify(t.json().person_merge));
  assert.equal(t.calls('merge').length, 0);
});
