// No test file creates temp folders with mkdtemp (sync, async or aliased) directly: they use tempDir() from test/helpers/tmp.js, which removes
// them when the process exits. (116 files used to leave their folders in $TMPDIR; 44,752 had piled up.)
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const testDir = join(root, 'test');

// A file listed here may call mkdtempSync itself, for the reason given.
export const ALLOWED = {
  'test/helpers/tmp.js': 'the helper itself',
  'test/temp-dir-guard.test.js': 'names mkdtemp to look for it',
  'test/isolation.test.js': 'needs a folder outside the OS temp dir, which the Codex sandbox allows, to prove a denied write',
  'test/build-isolation.test.js': 'needs a folder outside the OS temp dir (the sandbox allows tmp) to prove a denied write, and writes a child test script that makes its own temp dir',
};

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
}

test('no test file calls mkdtemp (any form) outside test/helpers/tmp.js and the allowlist', () => {
  const offenders = files(testDir)
    .map((f) => relative(root, f))
    .filter((f) => !(f in ALLOWED))
    .filter((f) => /\bmkdtemp\w*/.test(readFileSync(join(root, f), 'utf8')));
  assert.deepEqual(offenders, [], 'use tempDir(prefix) from test/helpers/tmp.js, or list the file in ALLOWED with a reason');
});

test('every allowlisted file exists and says why', () => {
  const all = new Set(files(testDir).map((f) => relative(root, f)));
  for (const [f, reason] of Object.entries(ALLOWED)) {
    assert.ok(all.has(f), `${f} is allowlisted but does not exist`);
    assert.ok(reason.length > 0);
  }
});
