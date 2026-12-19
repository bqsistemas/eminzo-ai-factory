// PR 3.1: `eminzo init checks` advises on accepted ADRs without a check, and never touches an existing checks.sh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const bin = join(fileURLToPath(new URL('..', import.meta.url)), 'factory/bin/init');
const CHECKS = '#!/bin/sh\nexit 0\n';
const adr = (n, title, status, extra = '') => `# ADR-00${n} ${title}\n\n## Status\n\n${status}\n\n${extra}\n`;

function repo(files, { tracked = true } = {}) {
  const root = tempDir('adr-checks-');
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), '{}\n');
  writeFileSync(join(root, 'factory/checks.sh'), CHECKS, { mode: 0o755 });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  if (tracked) git('add', '-A');
  return root;
}
const initChecks = (root) => spawnSync(bin, ['checks'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root } });

test('without ADRs the output is exactly today\'s', () => {
  const out = initChecks(repo({ 'package.json': '{"name":"x"}' }));
  assert.equal(out.status, 0);
  assert.equal(out.stdout, 'factory/checks.sh already exists; left untouched\n');
});

test('one suggestion per accepted ADR without a check, plus the stack tool, and checks.sh stays byte-identical', () => {
  const root = repo({
    'package.json': '{"name":"x"}',
    'docs/adr/0001-rest.md': adr(1, 'REST for the public API', 'Accepted'),
    'docs/adr/0002-ui.md': adr(2, 'UI never imports the db', 'Accepted', 'Enforced by: config/missing.cjs'),
    'docs/adr/0003-ok.md': adr(3, 'Lint architecture', 'Accepted', 'Enforced by: npm run lint:arch'),
    'docs/adr/0004-later.md': adr(4, 'Maybe GraphQL', 'Proposed'),
  });
  const out = initChecks(root);
  assert.equal(out.status, 0);
  const lines = out.stdout.trimEnd().split('\n');
  const adrLines = lines.filter((l) => /^suggestion: .*ADR-00/.test(l));
  assert.equal(adrLines.length, 2);
  assert.match(adrLines[0], /ADR-001 REST for the public API.*docs\/adr\/0001-rest\.md.*no Enforced by line/);
  assert.match(adrLines[1], /ADR-002 UI never imports the db.*docs\/adr\/0002-ui\.md.*Enforced by path not found: config\/missing\.cjs/);
  assert.match(out.stdout, /dependency-cruiser/);
  assert.match(out.stdout, /Semgrep/i);
  assert.equal(readFileSync(join(root, 'factory/checks.sh'), 'utf8'), CHECKS);
});

test('the structural tool follows the stack', () => {
  const files = { 'docs/adr/0001-x.md': adr(1, 'X', 'Accepted') };
  assert.match(initChecks(repo({ ...files, 'pyproject.toml': '[project]\nname="x"\n' })).stdout, /import-linter/);
  assert.match(initChecks(repo({ ...files, 'pom.xml': '<project/>' })).stdout, /ArchUnit/);
  assert.match(initChecks(repo({ ...files, 'build.gradle.kts': '' })).stdout, /ArchUnit/);
  const go = initChecks(repo({ ...files, 'go.mod': 'module x\n' })).stdout;
  assert.match(go, /Semgrep/i);
  assert.doesNotMatch(go, /dependency-cruiser|import-linter|ArchUnit/);
});

test('ADRs that are not tracked by git are not read; accepted ADRs all with a check add nothing', () => {
  assert.equal(initChecks(repo({ 'docs/adr/0001-x.md': adr(1, 'X', 'Accepted') }, { tracked: false })).stdout, 'factory/checks.sh already exists; left untouched\n');
  const ok = repo({ 'docs/adr/0001-x.md': adr(1, 'X', 'Accepted', 'Enforced by: factory/checks.sh') });
  assert.equal(initChecks(ok).stdout, 'factory/checks.sh already exists; left untouched\n');
});
