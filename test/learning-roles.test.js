// The spec-writer role asks for `## Product map impact` in spec.md. The generated agents (.claude, .codex) only point at the
// role file, so the role file is the one place to check; sync-agents --check keeps the adapters in step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));

test('the spec-writer role asks for ## Product map impact', () => {
  const text = readFileSync(join(repo, 'factory/roles/spec-writer.md'), 'utf8');
  assert.match(text, /^## Product map impact$/m);
  assert.match(text, /statements of the product map this change alters/);
  assert.match(text, /`None`/);
});
