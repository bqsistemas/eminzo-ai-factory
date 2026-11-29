// A wait only holds when the factory that builds the consumer can see its provider. An own-factory consumer lives in another
// factory, which cannot read the hosted job.json of this one, so a plan where it waits for a hosted provider is invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parsePlan, validatePlan } from '../factory/lib/plan.js';

const plan = (lines, waits) => ['## Repositories', ...lines, '', '## Contract', 'Additive.', '', '## Wait', ...waits, ''].join('\n');
const ctx = { main: 'web', related: [{ name: 'api', factory: 'installed' }, { name: 'docs', factory: 'not-installed' }] };
const problems = (text) => validatePlan(parsePlan(text), ctx);

test('an own-factory consumer cannot wait for a hosted provider', () => {
  const found = problems(plan(['1. docs: provides; the guide; built by: hosted job', '2. api: consumes; link it; built by: own factory', '3. web: consumes; use it; built by: this job'],
    ['- api waits for docs: pr_merged']));
  assert.equal(found.length, 1, found.join('; '));
  assert.equal(found[0], 'api is built by its own factory and cannot wait for docs, which a hosted job builds: that wait lives in another factory and would not be enforced. Use hosted job for api or drop the wait.');
});

test('the allowed shapes stay valid: this job or a hosted consumer waits for a hosted provider, an own-factory consumer for an own-factory one', () => {
  assert.deepEqual(problems(plan(['1. docs: provides; the guide; built by: hosted job', '2. web: consumes; use it; built by: this job'], ['- web waits for docs: pr_merged'])), []);
  assert.deepEqual(problems(plan(['1. api: provides; x; built by: own factory', '2. docs: consumes; x; built by: hosted job', '3. web: consumes; x; built by: this job'],
    ['- docs waits for api: pr_merged', '- web waits for docs: pr_merged'])), []);
  assert.deepEqual(problems(plan(['1. web: provides; x; built by: this job', '2. api: consumes; x; built by: own factory'], ['- api waits for web: pr_merged'])), []);
});

test('the spec writer role and the guide state the rule', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.match(readFileSync(`${root}factory/roles/spec-writer.md`, 'utf8'), /never waits for one built by a `hosted job`/);
  assert.match(readFileSync(`${root}docs/guide.md`, 'utf8'), /cannot wait for .*hosted/s);
});
