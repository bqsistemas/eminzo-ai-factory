// test/helpers/tmp.js: temp folders that a test file creates are removed when its process exits, even when it fails.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { tempDir } from './helpers/tmp.js';

const helper = fileURLToPath(new URL('./helpers/tmp.js', import.meta.url));

const child = (body) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { tempDir } from ${JSON.stringify(helper)};\n${body}`], { encoding: 'utf8' });

test('tempDir returns a new folder directly under tmpdir() with the given prefix', () => {
  const dir = tempDir('tmp-helper-shape-');
  assert.ok(statSync(dir).isDirectory());
  assert.equal(dirname(dir), tmpdir());
  assert.match(basename(dir), /^tmp-helper-shape-[A-Za-z0-9]{6}$/);
  assert.notEqual(tempDir('tmp-helper-shape-'), dir);
});

test('every folder is removed when the process exits, with its contents', () => {
  const res = child(`
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const a = tempDir('tmp-helper-exit-');
    const b = tempDir('tmp-helper-exit-');
    mkdirSync(join(a, 'deep/er'), { recursive: true });
    writeFileSync(join(a, 'deep/er/file'), 'x');
    console.log(JSON.stringify([a, b]));
  `);
  assert.equal(res.status, 0, res.stderr);
  const dirs = JSON.parse(res.stdout);
  assert.equal(dirs.length, 2);
  for (const d of dirs) assert.equal(existsSync(d), false, `${d} is gone`);
});

test('the folders are removed when the process dies on an uncaught error', () => {
  const res = child(`console.log(tempDir('tmp-helper-fail-')); throw new Error('boom');`);
  assert.notEqual(res.status, 0);
  assert.equal(existsSync(res.stdout.trim()), false);
});

test('a folder already removed by the test does not break the exit', () => {
  const res = child(`
    import { rmSync } from 'node:fs';
    const d = tempDir('tmp-helper-gone-');
    rmSync(d, { recursive: true });
    console.log(d);
  `);
  assert.equal(res.status, 0, res.stderr);
});
