// The documentation classifier: the gate skips a repository's checks when every path its branch changes is documentation.
// Default = .md, .rst and .adoc only. Never .txt (requirements.txt), .mdx (it compiles as code) or config of any kind.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_DOCS_PATHS, docsGlobs, docsOnly, isDocsPath } from '../factory/lib/docs-paths.js';

test('the default is exactly .md, .rst and .adoc at any depth', () => {
  assert.deepEqual([...DEFAULT_DOCS_PATHS], ['**/*.md', '**/*.rst', '**/*.adoc']);
  for (const p of ['README.md', 'docs/guide.md', 'a/b/c/NOTES.rst', 'x.adoc', 'docs/Readme.MD']) assert.equal(isDocsPath(p, {}), true, p);
});

test('requirements.txt, .mdx, config, CI files and code are not documentation', () => {
  for (const p of ['requirements.txt', 'notes.txt', 'page.mdx', 'package.json', 'tsconfig.json', 'config.yml', '.github/workflows/ci.yml', 'Makefile', 'src/a.js', 'md', 'README.md.bak', 'docs/readme.md/x.js']) {
    assert.equal(isDocsPath(p, {}), false, p);
  }
});

test('docsOnly: true only when every path is documentation', () => {
  assert.equal(docsOnly(['README.md', 'docs/a.rst'], {}), true);
  assert.equal(docsOnly(['README.md', 'src/a.js'], {}), false);
});

test('docsOnly: an empty list is never documentation only', () => {
  assert.equal(docsOnly([], {}), false);
});

test('checks.docs_paths replaces the default', () => {
  const config = { checks: { docs_paths: ['docs/**/*.md', 'CHANGELOG.md'] } };
  assert.equal(isDocsPath('docs/a/b.md', config), true);
  assert.equal(isDocsPath('CHANGELOG.md', config), true);
  assert.equal(isDocsPath('README.md', config), false, 'the default no longer applies');
  assert.equal(isDocsPath('docs/a.rst', config), false);
  assert.deepEqual(docsGlobs(config), ['docs/**/*.md', 'CHANGELOG.md']);
});

test('checks.docs_paths [] turns the classification off', () => {
  const config = { checks: { docs_paths: [] } };
  assert.equal(isDocsPath('README.md', config), false);
  assert.equal(docsOnly(['README.md'], config), false);
});

test('a malformed checks.docs_paths turns it off too (never skips more than asked)', () => {
  for (const bad of ['**/*.md', 5, null, {}, [1], ['ok.md', ''], ['ok.md', null]]) {
    assert.deepEqual(docsGlobs({ checks: { docs_paths: bad } }), [], JSON.stringify(bad));
    assert.equal(docsOnly(['README.md'], { checks: { docs_paths: bad } }), false, JSON.stringify(bad));
  }
});

test('an unset config or checks block uses the default', () => {
  for (const config of [undefined, null, {}, { checks: {} }]) assert.deepEqual(docsGlobs(config), [...DEFAULT_DOCS_PATHS]);
});

// This repository's own factory config: its markdown is mostly product prompts and docs that tests read, so the list is narrow.
test('this repository never treats a prompt, skill, template or tested doc as documentation', async () => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const config = JSON.parse(readFileSync(new URL('../factory/config.json', import.meta.url), 'utf8'));
  const tracked = execFileSync('git', ['ls-files', '*.md'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).split('\n').filter(Boolean);
  const readByTests = ['README.md', 'CONTRIBUTING.md', 'CLAUDE.md', 'docs/guide.md', 'docs/releasing.md', 'docs/mcp.md', 'docs/product-stage.md', 'docs/factory-explicado.md', 'docs/codex-costs.md', 'cli/README.md'];
  const wrong = tracked.filter((p) => /^(factory|\.claude|\.agents|\.codex|cli)\//.test(p) || readByTests.includes(p)).filter((p) => isDocsPath(p, config));
  assert.deepEqual(wrong, []);
  assert.equal(isDocsPath('docs/how-a-round-runs.md', config), true, 'the list still skips what no test reads');
});
