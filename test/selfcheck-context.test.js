// `job <id> selfcheck` fails when a context worktree has changes: the context is read-only and the hook only covers the builder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, atIntake, ok } from './helpers/context-job.js';

test('AC-4: a modified file in a context worktree fails selfcheck and names the repository; a clean or missing one does not', () => {
  const t = atIntake({ related: [{ name: 'docs' }] });
  ok(t.toSpec('- docs: read'));
  assert.doesNotMatch(t.job(ID, 'selfcheck').stdout, /context docs/);
  writeFileSync(join(t.ctx('docs'), 'README.md'), 'changed\n');
  const res = t.job(ID, 'selfcheck');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stdout, /selfcheck: context docs: uncommitted: README\.md/);
  t.patch((j) => { j.context.ghost = { sha: 'a'.repeat(40), ref: 'origin/main', fetched: true, at: 'x', round: 0 }; });
  assert.doesNotMatch(t.job(ID, 'selfcheck').stdout, /ghost/);
});
