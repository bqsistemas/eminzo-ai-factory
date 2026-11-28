// Guard: a test harness that removes NODE_TEST_CONTEXT from a child env (so the child no longer looks like a test run)
// must also set EMINZO_INDEX_PATH and EMINZO_CHECKS_LOCK, or that child writes the developer's real ~/.eminzo/index.sqlite
// and takes (or waits for) the real ~/.eminzo/checks.lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const files = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.js') ? [join(d, e.name)] : []));

// delete env.NODE_TEST_CONTEXT, or { NODE_TEST_CONTEXT, ...rest } = process.env
const STRIPS = /delete\s+[\w.]+\.NODE_TEST_CONTEXT|\{\s*NODE_TEST_CONTEXT\s*,\s*\.\.\./;

for (const variable of ['EMINZO_INDEX_PATH', 'EMINZO_CHECKS_LOCK']) {
  test(`no test file strips NODE_TEST_CONTEXT from a child env without setting ${variable}`, () => {
    const offenders = files(dir).filter((f) => {
      const text = readFileSync(f, 'utf8');
      return STRIPS.test(text) && !text.includes(variable);
    }).map((f) => f.slice(dir.length));
    assert.deepEqual(offenders, [], `set ${variable} (usually "off") in the child env`);
  });
}

test('the guard recognises both ways of stripping the marker', () => {
  assert.ok(STRIPS.test('delete env.NODE_TEST_CONTEXT;'));
  assert.ok(STRIPS.test('const { NODE_TEST_CONTEXT, ...parentEnv } = process.env;'));
  assert.ok(!STRIPS.test('env: { NODE_TEST_CONTEXT: "child-v8" }'));
});
