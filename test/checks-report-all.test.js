// A generated factory/checks.sh runs every step and fails at the end naming each failed step, so one gate
// run shows all the problems (a format failure no longer hides the test failure behind it). A tool that
// cannot run at all still stops the script at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checksFor } from '../factory/lib/stacks.js';

const repoOf = (files, packageJson = null) => ({ files, packageJson, read: () => '' });

/** A sandbox with the generated script and stub tools in bin/. A stub exits with `codes[name]` (default 0) and logs its arguments. */
function sandbox(repo, codes = {}) {
  const root = mkdtempSync(join(tmpdir(), 'checks-all-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const tool of ['npm', 'npx', 'go', 'python', 'cargo']) {
    writeFileSync(join(bin, tool), `#!/bin/sh\necho "$0 $*" >> "${root}/ran.log"\ncase "$*" in *--listTests*) echo related.test.js; exit 0;; esac\ncase "$*" in\n${Object.entries(codes).map(([k, v]) => `  *"${k}"*) exit ${v};;`).join('\n')}\nesac\nexit 0\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  writeFileSync(join(root, 'checks.sh'), checksFor(repo).script);
  return root;
}
const run = (root, env = {}) => spawnSync('sh', ['checks.sh'], { cwd: root, encoding: 'utf8', env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin`, ...env } });

const NODE = repoOf(['package.json'], { scripts: { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'jest' } });

test('a passing script runs every step and exits 0', () => {
  const root = sandbox(NODE);
  const r = run(root);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /failed:/);
  assert.equal(readFileSync(join(root, 'ran.log'), 'utf8').split('\n').filter(Boolean).length, 3, 'lint, typecheck and test all ran');
});

test('a failing first step does not stop the later ones: the script exits 1 naming every failed step', () => {
  const root = sandbox(NODE, { 'run lint': 1, test: 1 });
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /factory\/checks\.sh: failed: lint test$/m);
  assert.doesNotMatch(r.stderr, /typecheck/, 'a step that passed is not named');
});

test('only the failing steps are named, whichever they are', () => {
  const r = run(sandbox(NODE, { typecheck: 2 }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed: typecheck$/m);
});

test('a go script runs go test even when go vet fails', () => {
  const root = sandbox(repoOf(['go.mod']), { vet: 1, 'test ./': 1 });
  const r = run(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed: vet test$/m);
});

test('a tool that cannot run (exit 127) stops the script at once', () => {
  const root = sandbox(NODE, { 'run lint': 127 });
  const r = run(root);
  assert.equal(r.status, 127);
  assert.doesNotMatch(r.stderr, /failed:/);
});

test('focused mode: the narrowed run fails the script too, together with an earlier failed step', () => {
  const root = sandbox(repoOf(['pytest.ini']), { pytest: 1 });
  writeFileSync(join(root, 'test_a.py'), '');
  writeFileSync(join(root, 'changed.txt'), 'test_a.py\n');
  const r = run(root, { FACTORY_CHECK_MODE: 'focused', FACTORY_CHANGED_FILES: join(root, 'changed.txt') });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed: test$/m);
  const ok = sandbox(repoOf(['pytest.ini']));
  writeFileSync(join(ok, 'test_a.py'), '');
  writeFileSync(join(ok, 'changed.txt'), 'test_a.py\n');
  assert.equal(run(ok, { FACTORY_CHECK_MODE: 'focused', FACTORY_CHANGED_FILES: join(ok, 'changed.txt') }).status, 0);
});

test('a node script keeps a failed lint in focused mode instead of letting the narrowed test hide it', () => {
  const root = sandbox(repoOf(['package.json'], { scripts: { lint: 'eslint .', test: 'jest' } }), { 'run lint': 1 });
  writeFileSync(join(root, 'a.js'), '');
  writeFileSync(join(root, 'changed.txt'), 'a.js\n');
  const r = run(root, { FACTORY_CHECK_MODE: 'focused', FACTORY_CHANGED_FILES: join(root, 'changed.txt') });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /failed: lint$/m);
});

test('focused mode: a tool that cannot run (127) still stops the script instead of becoming a failed step', () => {
  const root = sandbox(repoOf(['pytest.ini']));
  chmodSync(join(root, 'bin/python'), 0o644); // xargs answers 126 for a command it cannot execute
  writeFileSync(join(root, 'test_a.py'), '');
  writeFileSync(join(root, 'changed.txt'), 'test_a.py\n');
  const r = run(root, { FACTORY_CHECK_MODE: 'focused', FACTORY_CHANGED_FILES: join(root, 'changed.txt') });
  assert.equal(r.status, 126);
  assert.doesNotMatch(r.stderr, /failed:/);
});
