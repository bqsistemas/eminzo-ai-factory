// Related repositories phase 4: a design path with a `<name>:` prefix belongs to another repository and never
// counts in this repository's overlap check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { scopeTokens } from '../factory/lib/diff.js';
import { jobScope, overlaps } from '../factory/lib/overlap.js';

const spec = (...lines) => `# Spec: x\n\n## Design\n${lines.map((l) => `- ${l}`).join('\n')}\n\n## Acceptance criteria\n- AC-1: y\n`;

test('scopeTokens lists prefixed paths as foreign, never as files or unsafe', () => {
  const out = scopeTokens(spec('`src/app.js:1-5`: here', '`api:src/routes.js:10-20`: there', '`acme/api:lib/x.ts`: there too'), 'Design');
  assert.deepEqual([...out.files], ['src/app.js']);
  assert.deepEqual([...out.foreign].sort(), ['acme/api:lib/x.ts', 'api:src/routes.js']);
  assert.deepEqual(out.unsafe, []);
});

test('a URL or a code token with a colon is not a foreign path', () => {
  const out = scopeTokens(spec('`https://x.dev/a`: doc', '`a: b`: code'), 'Design');
  assert.equal(out.foreign.size, 0);
});

function addJob(dir, job, specText) {
  const jobDir = join(dir, 'factory/jobs', job.id);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ round: 0, ...job }));
  writeFileSync(join(jobDir, 'spec.md'), specText);
  return job;
}

test('prefixed tokens neither block nor match local paths in overlaps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-overlap-foreign-'));
  const older = addJob(dir, { id: '001-a', stage: 'review' }, spec('`api:src/routes.js`: there'));
  const mine = addJob(dir, { id: '002-b', stage: 'build' }, spec('`src/routes.js`: here', '`api:src/routes.js`: there'));
  assert.deepEqual([...jobScope(dir, older)], []);
  assert.deepEqual([...jobScope(dir, mine)], ['src/routes.js']);
  assert.deepEqual(overlaps(dir, mine, [older, mine]), []);
});

test('a prefixed token with a .. segment is never a foreign path', () => {
  const out = scopeTokens(spec('`api:../secret.js`: no', '`api:a/../b.js`: no'), 'Design');
  assert.equal(out.foreign.size, 0);
  assert.equal(out.files.size, 0);
});
