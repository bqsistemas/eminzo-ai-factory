// ADRs 0001 to 0004 and the guides say how the capability switches default and who writes them (amended in place, still accepted).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const adr = (n) => read(`docs/adr/${n}`);

test('ADR 0001: Clarify is on by default and can be turned off by config, for baseline measurements', () => {
  const t = adr('0001-clarify-in-intake.md');
  assert.match(t, /`clarify\.enabled: true` by default/);
  assert.match(t, /turned off .* baseline measurements/);
  assert.doesNotMatch(t, /Switches, off by default/);
  assert.match(t, /## Status\s+accepted/i);
  assert.match(t, /Enforced by:/);
});

test('ADRs 0002 and 0003: the switch is on when the tool was installed through the installer, otherwise off', () => {
  for (const [file, key] of [['0002-codegraph-code-index.md', 'code_index'], ['0003-engram-memory-levels.md', 'memory']]) {
    const t = adr(file);
    assert.match(t, new RegExp(`\`${key}\\.enabled\` is on when .* installed through the installer \\(which writes it\\), otherwise off`), file);
    assert.doesNotMatch(t, new RegExp(`\`${key}\\.enabled: false\` by default`), file);
    assert.match(t, /## Status\s+accepted/i, file);
    assert.match(t, /Enforced by:/, file);
  }
});

test('ADR 0004: the installer writes the switches, the Capabilities step and the capabilities command', () => {
  const t = adr('0004-managed-tools-outside-repos.md');
  assert.match(t, /Capabilities \(CodeGraph and Engram, both checked/);
  assert.match(t, /writes the switches to `~\/\.eminzo\/config\.json`/);
  assert.match(t, /`eminzo capabilities on\|off/);
  assert.match(t, /the engine's default \(Clarify on, the code index and memory off\)/);
  assert.doesNotMatch(t, /Installing is not enabling/);
  assert.match(t, /## Status\s+accepted/i);
  assert.match(t, /Enforced by: `test\/managed-tools\.test\.js`/);
});

test('the guides document eminzo capabilities and the new defaults', () => {
  for (const doc of ['docs/guide.md', 'cli/README.md']) {
    const t = read(doc);
    assert.match(t, /eminzo capabilities/, doc);
    assert.match(t, /Clarify is on by default/, doc);
    assert.doesNotMatch(t, /are all off until you turn them on/, doc);
    assert.doesNotMatch(t, /Installing never switches a capability on/, doc);
  }
});

test('docs/baseline.md says how to measure a baseline now', () => {
  assert.match(read('docs/baseline.md'), /eminzo capabilities off clarify codegraph engram/);
});
