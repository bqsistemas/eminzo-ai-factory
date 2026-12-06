// PR 3.1: `eminzo doctor` says how many accepted decisions have no check; info only, never a warning or a failure.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { checks } from '../cli/src/doctor.js';

const adr = (n, status, extra = '') => `# ADR-00${n} Decision ${n}\n\n## Status\n\n${status}\n\n${extra}\n`;

function adrCheck(files) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-adr-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.3.x' }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  spawnSync('git', ['add', '-A'], { cwd: root });
  const home = mkdtempSync(join(tmpdir(), 'doctor-adr-home-'));
  return checks({ version: '0.3.1', home, env: { ...process.env, FACTORY_ROOT: root }, cwd: root }).results.filter((r) => r.id === 'adr_checks');
}

test('doctor: counts accepted decisions and those without a check, at ok level', () => {
  const [c, ...rest] = adrCheck({
    'docs/adr/0001-a.md': adr(1, 'Accepted'),
    'docs/adr/0002-b.md': adr(2, 'Accepted', 'Enforced by: npm run lint:arch'),
    'docs/adr/0003-c.md': adr(3, 'Accepted', 'Enforced by: scripts/missing.sh'),
    'docs/adr/0004-d.md': adr(4, 'Proposed'),
  });
  assert.equal(rest.length, 0);
  assert.equal(c.level, 'ok');
  assert.equal(c.detail, '3 accepted decisions, 2 without a check (run eminzo init checks)');
});

test('doctor: when every decision has a check it says so; without accepted decisions there is no line', () => {
  const [c] = adrCheck({ 'docs/adr/0001-a.md': adr(1, 'Accepted', 'Enforced by: npm run lint:arch') });
  assert.equal(c.level, 'ok');
  assert.equal(c.detail, '1 accepted decision, all with a check');
  assert.deepEqual(adrCheck({ 'docs/adr/0001-a.md': adr(1, 'Proposed') }), []);
  assert.deepEqual(adrCheck({}), []);
});
