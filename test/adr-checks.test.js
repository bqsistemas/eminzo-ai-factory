// PR 3.1: an ADR declares its check with `Enforced by: <path or command>`; accepted ADRs without one are listed.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseAdr } from '../factory/lib/guidance.js';
import { adrsWithoutCheck } from '../factory/lib/adr-checks.js';

const adr = (extra, status = 'Accepted') => `# ADR-007 Cart lives on the server\n\n## Status\n\n${status}\n\n${extra}\n`;

test('parseAdr: enforcedBy is null without the line', () => {
  assert.equal(parseAdr(adr('No check here.'), 'a.md').enforcedBy, null);
});

test('parseAdr: plain, bullet and bold keys, any case, anywhere in the file', () => {
  for (const line of ['Enforced by: .dependency-cruiser.cjs', '- Enforced by: .dependency-cruiser.cjs', '* enforced BY: .dependency-cruiser.cjs',
    '**Enforced by:** .dependency-cruiser.cjs', '**Enforced by**: .dependency-cruiser.cjs', '- **Enforced by:** `.dependency-cruiser.cjs`']) {
    assert.equal(parseAdr(adr(line), 'a.md').enforcedBy, '.dependency-cruiser.cjs', line);
  }
  assert.equal(parseAdr(`---\nstatus: accepted\n---\n# T\nEnforced by: npm run lint:arch\n`, 'a.md').enforcedBy, 'npm run lint:arch');
});

test('parseAdr: an empty value is null and the status and title still parse', () => {
  const r = parseAdr(adr('Enforced by:'), 'a.md');
  assert.equal(r.enforcedBy, null);
  assert.equal(r.status, 'accepted');
  assert.equal(r.title, 'ADR-007 Cart lives on the server');
});

const accepted = (file, enforcedBy, title = file) => ({ file, title, status: 'accepted', enforcedBy });

test('adrsWithoutCheck: lists accepted ADRs with no Enforced by line', () => {
  const out = adrsWithoutCheck({ adrs: [accepted('docs/adr/0001.md', null, 'ADR-1 REST')], exists: () => true });
  assert.deepEqual(out, [{ title: 'ADR-1 REST', file: 'docs/adr/0001.md', reason: 'no Enforced by line' }]);
});

test('adrsWithoutCheck: other statuses are ignored', () => {
  const adrs = ['proposed', 'superseded', 'deprecated', 'rejected', 'unknown'].map((status) => ({ ...accepted(`${status}.md`, null), status }));
  assert.deepEqual(adrsWithoutCheck({ adrs, exists: () => false }), []);
});

test('adrsWithoutCheck: a path that does not exist is listed, one that exists is not', () => {
  const adrs = [accepted('a.md', 'config/arch.cjs'), accepted('b.md', './scripts/arch.sh'), accepted('c.md', '.dependency-cruiser.cjs')];
  const seen = [];
  const out = adrsWithoutCheck({ adrs, exists: (p) => { seen.push(p); return p === 'scripts/arch.sh'; } });
  assert.deepEqual(out.map((o) => [o.file, o.reason]), [
    ['a.md', 'Enforced by path not found: config/arch.cjs'],
    ['c.md', 'Enforced by path not found: .dependency-cruiser.cjs'],
  ]);
  assert.ok(seen.includes('scripts/arch.sh'), 'a leading ./ is dropped before the lookup');
});

test('adrsWithoutCheck: a command is accepted as is and never looked up', () => {
  const out = adrsWithoutCheck({ adrs: [accepted('a.md', 'npm run lint:arch'), accepted('b.md', 'semgrep --config rules/')], exists: () => { throw new Error('looked up'); } });
  assert.deepEqual(out, []);
});

test('parseAdr: a fenced example is not the check; the line outside the fence is', () => {
  const fenced = adr('```\nEnforced by: example.sh\n```\n\n~~~\nEnforced by: other.sh\n~~~');
  assert.equal(parseAdr(fenced, 'a.md').enforcedBy, null);
  assert.equal(parseAdr(`${fenced}\nEnforced by: real.sh\n`, 'a.md').enforcedBy, 'real.sh');
});

test('parseAdr: a backticked value with trailing text gives the content of the first pair', () => {
  assert.equal(parseAdr(adr('Enforced by: `scripts/a.sh` (CI)'), 'a.md').enforcedBy, 'scripts/a.sh');
});

test('parseAdr: placeholders mean no check', () => {
  for (const v of ['none', 'TBD', 'N/A', '-', 'None']) assert.equal(parseAdr(adr(`Enforced by: ${v}`), 'a.md').enforcedBy, null, v);
});

test('adrsWithoutCheck: a URL or any scheme value is accepted as is, never looked up', () => {
  const adrs = [accepted('a.md', 'https://x.io/rule'), accepted('b.md', 'semgrep:rules/arch.yml')];
  assert.deepEqual(adrsWithoutCheck({ adrs, exists: () => { throw new Error('looked up'); } }), []);
});
