// AC-5: the suite must not depend on the `base` of the real factory/config.json. A fake repository only creates and
// publishes `main`, so any test that copies the real config into another folder must pin `base` in that same file.
// The detector is static: it reads the sources and looks for the forms the tests use (join(repo, 'factory/config.json'),
// new URL('../factory/config.json', import.meta.url)); a copy made through a variable it cannot follow is not seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tests = fileURLToPath(new URL('.', import.meta.url));

const READS_REAL_CONFIG = /\b(?:readFileSync|cpSync|copyFileSync)\(\s*(?:join\(\s*(?:repo|REPO|repoRoot|REPO_ROOT)\s*,\s*['"`]factory\/config\.json['"`]|new URL\(\s*['"`](?:\.\.\/)+factory\/config\.json['"`])/;
const WRITES_A_CONFIG = /\b(?:writeFileSync|cpSync|copyFileSync|writeFile)\([^;]*factory\/config\.json/;
const PINS_BASE = /(?:\bbase\s*:|\.base\s*=|\[\s*['"`]base['"`]\s*\]|[{,]\s*base\s*[,}])/;

/** The sources that read the real factory/config.json, write a factory/config.json elsewhere and never set `base`. */
export function unpinnedConfigCopies(sources) {
  return Object.entries(sources)
    .filter(([, text]) => READS_REAL_CONFIG.test(text) && WRITES_A_CONFIG.test(text) && !PINS_BASE.test(text))
    .map(([name]) => name);
}

test('AC-5: the detector flags a source that copies the real config without base and not one that pins base', () => {
  const copies = [
    "const text = readFileSync(join(repo, 'factory/config.json'), 'utf8');",
    "writeFileSync(join(root, 'factory/config.json'), text);",
  ].join('\n');
  const pinned = `${copies}\nconst cfg = { ...JSON.parse(text), base: 'origin/main' };`;
  const viaUrl = "const c = readFileSync(new URL('../factory/config.json', import.meta.url), 'utf8');\nwriteFileSync(join(dir, 'factory/config.json'), c);";
  const onlyReads = "const config = JSON.parse(readFileSync(join(repo, 'factory/config.json'), 'utf8'));\nassert.ok(config.models);";
  assert.deepEqual(unpinnedConfigCopies({ copies, pinned, viaUrl, onlyReads, assigned: `${copies}\ncfg.base = 'origin/main';` }), ['copies', 'viaUrl']);
});

test('AC-5: no test or helper of this tree copies the real config without pinning base', () => {
  const sources = {};
  for (const dir of ['', 'helpers']) {
    for (const name of readdirSync(join(tests, dir))) {
      if (name.endsWith('.js') && name !== 'config-base-guard.test.js') sources[join(dir, name)] = readFileSync(join(tests, dir, name), 'utf8');
    }
  }
  // A protected test cannot be edited by a job: it is out of this guard's reach.
  const protectedTests = JSON.parse(readFileSync(join(tests, '../factory/config.json'), 'utf8')).protected_tests ?? [];
  for (const rel of protectedTests) delete sources[rel.replace(/^test\//, '')];
  assert.deepEqual(unpinnedConfigCopies(sources), [], 'pin `base` (for example base: "origin/main") where these files copy factory/config.json');
});
