// PR 1.3: `eminzo doctor` warns (never fails) about a root CLAUDE.md or AGENTS.md of more than 100 lines.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { checks } from '../cli/src/doctor.js';

function repoWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'short-map-'));
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.3.x' }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  const home = mkdtempSync(join(tmpdir(), 'short-map-home-'));
  return checks({ version: '0.3.1', home, env: { ...process.env, FACTORY_ROOT: root }, cwd: root }).results.filter((r) => r.id === 'root_guides');
}
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

test('doctor: 100 lines is fine, 101 warns, and the detail names the file and the advice', () => {
  assert.deepEqual(repoWith({ 'CLAUDE.md': lines(100), 'AGENTS.md': lines(100) }), []);
  const [w, ...rest] = repoWith({ 'CLAUDE.md': lines(101) });
  assert.equal(rest.length, 0);
  assert.equal(w.level, 'warn');
  assert.match(w.detail, /CLAUDE\.md \(101 lines\)/);
  assert.match(w.detail, /every agent of every job/);
  assert.match(w.detail, /folder/);
  assert.match(w.detail, /\.claude\/rules/);
  assert.match(w.detail, /skills/);
});

test('doctor: one warning lists both long files; a repository with neither file adds no check', () => {
  const [w] = repoWith({ 'CLAUDE.md': lines(150), 'AGENTS.md': lines(120) });
  assert.match(w.detail, /CLAUDE\.md \(150 lines\)/);
  assert.match(w.detail, /AGENTS\.md \(120 lines\)/);
  assert.deepEqual(repoWith({}), []);
});
