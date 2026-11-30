// Related repositories phase 4: the optional `## Repositories` section of intake.md, and the xs lane that never
// applies when another repository has to change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parseIntake } from '../factory/lib/intake.js';
import { decideLane } from '../factory/lib/route.js';

const HEADER = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: xs\n\nOne sentence.\n';
const config = JSON.parse(readFileSync(new URL('../factory/config.json', import.meta.url), 'utf8'));

test('without ## Repositories the result has no repositories key', () => {
  assert.deepEqual(parseIntake(HEADER), { decision: 'ACCEPT', risk: 'low', surfaces: [], rescoped: false, size: 'xs' });
});

test('## Repositories lists one repository per line as change or read, in order', () => {
  const out = parseIntake(`${HEADER}\n## Scope\nx\n\n## Repositories\n- api: change\n- \`web-app\`: read\n`);
  assert.deepEqual(out.repositories, [{ name: 'api', access: 'change' }, { name: 'web-app', access: 'read' }]);
});

test('a slug name is accepted, prose lines are ignored and the section ends at the next heading', () => {
  const out = parseIntake(`${HEADER}\n## Repositories\nThe task touches:\n- acme/api: change\n\n## Reason\n- other: change\n`);
  assert.deepEqual(out.repositories, [{ name: 'acme/api', access: 'change' }]);
});

test('an empty section gives an empty list', () => {
  assert.deepEqual(parseIntake(`${HEADER}\n## Repositories\n`).repositories, []);
});

test('a malformed line, an unknown access or a repeated name is refused', () => {
  assert.throws(() => parseIntake(`${HEADER}\n## Repositories\n- api\n`), /Repositories/);
  assert.throws(() => parseIntake(`${HEADER}\n## Repositories\n- api: edit\n`), /change or read/);
  assert.throws(() => parseIntake(`${HEADER}\n## Repositories\n- api: change\n- api: read\n`), /more than once/);
});

test('the header is unchanged: a Repositories section never replaces a header line', () => {
  assert.throws(() => parseIntake('## Repositories\n- api: change\n'), /line 1/);
});

test('decideLane: xs never applies when another repository has to change', () => {
  const intake = { size: 'xs', risk: 'low', surfaces: [] };
  assert.equal(decideLane(config, intake).lane, 'xs');
  const out = decideLane(config, { ...intake, repositories: [{ name: 'api', access: 'change' }] });
  assert.equal(out.lane, 'normal');
  assert.match(out.reason, /another repository/);
});

test('decideLane: a read-only repository does not stop xs', () => {
  assert.equal(decideLane(config, { size: 'xs', risk: 'low', surfaces: [], repositories: [{ name: 'api', access: 'read' }] }).lane, 'xs');
});

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the intake role documents the optional ## Repositories section and keeps the five-line header', () => {
  const text = read('factory/roles/intake.md');
  assert.match(text, /## Repositories/);
  assert.match(text, /- <name>: change/);
  assert.match(text, /- <name>: read/);
  assert.match(text, /names exactly as the related list prints them/i);
  assert.match(text, /never `xs`|never write `xs`/i);
  assert.match(text, /SIZE: xs\n\n<one plain sentence/);
  assert.doesNotMatch(text, /smoke|eminzo/i);
});


test('only the exact heading is the section: `## Repositories in scope` and `### Related repositories` are not', () => {
  assert.equal(parseIntake(`${HEADER}\n## Repositories in scope\n- one bullet\n`).repositories, undefined);
  assert.equal(parseIntake(`${HEADER}\n## Related repositories\n- api: edit\n`).repositories, undefined);
  assert.deepEqual(parseIntake(`${HEADER}\n### repositories:\n- api: read\n`).repositories, [{ name: 'api', access: 'read' }]);
});

test('NEEDS-INFO and REJECT ignore the section', () => {
  for (const decision of ['NEEDS-INFO', 'REJECT']) {
    const out = parseIntake(`${decision}\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: s\n\n## Repositories\n- nonsense\n`);
    assert.equal(out.repositories, undefined);
  }
});
