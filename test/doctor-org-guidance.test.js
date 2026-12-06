// PR 2.1: `eminzo doctor` shows the organization source and whether this machine can read it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checks } from '../cli/src/doctor.js';
import { orgSource } from './helpers/org-source.js';

function doctorWith(org_guidance, home) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-org-'));
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.3.x', ...(org_guidance === undefined ? {} : { org_guidance }) }));
  return checks({ version: '0.3.1', home, env: { ...process.env, FACTORY_ROOT: root }, cwd: root }).results.filter((r) => r.id === 'org_guidance');
}

test('doctor: nothing when org_guidance is not configured', () => {
  assert.deepEqual(doctorWith(undefined, mkdtempSync(join(tmpdir(), 'h-'))), []);
});

test('doctor: a readable source is ok and names the repository, ref and commit', () => {
  const s = orgSource();
  const [c, ...rest] = doctorWith({ repo: s.bare, ref: 'v1', paths: ['standards/'] }, s.home);
  assert.equal(rest.length, 0);
  assert.equal(c.level, 'ok');
  assert.ok(c.detail.includes(s.bare));
  assert.match(c.detail, /v1/);
  assert.ok(c.detail.includes(s.sha.slice(0, 12)));
});

test('doctor: an unreadable source, a branch ref and a bad shape are warnings, never failures', () => {
  const s = orgSource();
  const [gone] = doctorWith({ repo: join(s.home, 'nope.git'), ref: 'v1', paths: ['standards/'] }, s.home);
  assert.equal(gone.level, 'warn');
  assert.match(gone.detail, /cannot be read|could not read/);
  const [branch] = doctorWith({ repo: s.bare, ref: 'main', paths: ['standards/'] }, s.home);
  assert.equal(branch.level, 'warn');
  assert.match(branch.detail, /is a branch/);
  const [bad] = doctorWith({ repo: s.bare, ref: 'v1', paths: [] }, s.home);
  assert.equal(bad.level, 'warn');
  assert.match(bad.detail, /paths/);
});
