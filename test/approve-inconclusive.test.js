// Plan P1-1: factory/bin/approve, the deterministic approver. APPROVE and ESCALATE write
// decision.md; anything else is "inconclusive" and writes nothing (the LLM approver runs).
// Inconclusive: sensitive paths, risk, security surface and any spec deviation (split from test/approve.test.js, D2).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scopeTokens } from '../factory/lib/diff.js';

import { GIT_ENV, ID, SPEC, fixture, git, inconclusive, repo } from './helpers/approve-fixture.js';

describe('bin/approve: inconclusive (the LLM approver decides)', () => {
  for (const path of ['src/auth.js', 'src/secrets.js', 'lib/credentials.js', 'src/permissions.js', 'db/migration-3.sql', '.env.example']) {
    test(`a sensitive path (${path}) forces the LLM`, () => {
      inconclusive(fixture({ branch: { [path]: 'x\n' }, spec: SPEC(`- \`${path}\``) }), new RegExp(`sensitive path: ${path.replace(/\./g, '\\.')}`));
    });
  }

  test('risk high forces the LLM', () => {
    inconclusive(fixture({ job: { intake: { decision: 'ACCEPT', risk: 'high', surfaces: [], rescoped: false } } }), /risk high/);
  });

  test('a security surface forces the LLM', () => {
    inconclusive(fixture({ job: { intake: { decision: 'ACCEPT', risk: 'low', surfaces: ['security'], rescoped: false } } }), /security surface/);
  });

  test('a build.md with no Spec deviations section forces the LLM: a missing section is never read as no deviations', () => {
    inconclusive(fixture({ build: 'STATUS: READY\n\n# Build\n' }), /build\.md has no Spec deviations section/);
  });

  test('a deviation under a sub-heading of the section still forces the LLM', () => {
    inconclusive(fixture({ build: 'STATUS: READY\n\n## Spec deviations\n### Goal change\nThe feature now does Y\n\n## PR\n#1\n' }), /spec deviations in build\.md \(1\)/);
  });

  test('any spec deviation in build.md forces the LLM, in free text', () => {
    inconclusive(fixture({ build: 'STATUS: READY\n\n## Spec deviations\nThe label moved to the footer, as the ui review of round 1 asked\n' }), /spec deviations in build\.md \(1\)/);
  });
});
