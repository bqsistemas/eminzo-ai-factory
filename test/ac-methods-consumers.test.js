// The other readers of AC lines keep working when a criterion carries a `[method]` tag, and show it where they list criteria.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parsePlan } from '../factory/lib/plan.js';
import { roundContext } from '../factory/lib/round-context.js';

test('plan.js groups tagged criteria under their repository like untagged ones', () => {
  const spec = [
    '## Repositories', '1. api: provides; add an endpoint', '2. web: consumes; show it', '',
    '## Acceptance criteria', '### api', '- AC-1 [test]: the endpoint answers', '### web', '- AC-2 [demo]: the card has room', '- **AC-3 [inspect]**: the label reads Save', '',
  ].join('\n');
  const plan = parsePlan(spec);
  assert.deepEqual(plan.acs.groups.map((g) => [g.heading, g.ids]), [['api', ['AC-1']], ['web', ['AC-2', 'AC-3']]]);
  assert.deepEqual(plan.acs.loose, []);
});

test('context.md lists the criteria with their method, for the reviewers', () => {
  const root = mkdtempSync(join(tmpdir(), 'ctx-methods-'));
  const dir = join(root, 'factory/jobs/001-x');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(dir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1 [test]: a\n- AC-2 [demo]: b\n- AC-3: c\n');
  const text = roundContext(root, { base: 'origin/main' }, { id: '001-x', round: 1, worktree: root, branch: 'factory/001-x' });
  assert.match(text, /^- AC-1 \[test\]: a$/m);
  assert.match(text, /^- AC-2 \[demo\]: b$/m);
  assert.match(text, /^- AC-3: c$/m);
});
