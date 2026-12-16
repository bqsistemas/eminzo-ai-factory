// The dependency-free JSON Schema validator and the pinned job.snapshot v1 contract it checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { checkSchema, validate } from '../factory/lib/json-schema.js';
import { snapshotSchema, validateSnapshot } from '../factory/lib/job-snapshot.js';

const fixtures = fileURLToPath(new URL('./fixtures/job-snapshot/', import.meta.url));
const load = (kind, file) => JSON.parse(readFileSync(`${fixtures}${kind}/${file}`, 'utf8'));
const batch = (event) => ({ schema_version: 1, batch_id: '00000000-0000-4000-8000-000000000000', priority: 'live', events: [event] });

test('AC-2: the pinned schema is usable and accepts the 10 valid fixtures', () => {
  const schema = checkSchema(snapshotSchema());
  const files = readdirSync(`${fixtures}valid`).sort();
  assert.equal(files.length, 10);
  for (const file of files) assert.deepEqual(validate(schema, batch(load('valid', file))), [], file);
});

test('AC-2: each of the 7 invalid fixtures is rejected at the field that breaks it, without its value', () => {
  const where = { title: '/job/title', branch: '/job/branch', worktree: '/job/worktree', 'unknown-field': '/job/mood', 'local-path': '/job/repos/0/checkout', 'gate-run-unknown-field': '/job/gate_runs/0/host', 'tests-negative': '/job/tests/files_changed' };
  const keyword = { 'tests-negative': 'minimum' };
  const files = readdirSync(`${fixtures}invalid`).sort();
  assert.equal(files.length, 7);
  for (const file of files) {
    const event = load('invalid', file);
    const errors = validateSnapshot(event);
    const name = file.replace('.json', '');
    assert.ok(errors.some((e) => e.path === where[name] && e.keyword === (keyword[name] ?? 'additionalProperties')), `${file}: ${JSON.stringify(errors)}`);
    const text = JSON.stringify(errors);
    for (const value of ['Add refund endpoint', 'factory/047-refunds', '.worktrees/047-refunds', '/Users/alex', 'happy']) assert.ok(!text.includes(value), `${file} leaks ${value}`);
  }
});

// One accepting and one rejecting case for every supported keyword.
const CASES = [
  ['type', { type: 'integer' }, 3, 'x'],
  ['type', { type: ['string', 'null'] }, null, 1],
  ['const', { const: 1 }, 1, 2],
  ['enum', { enum: ['a', { b: 1 }] }, { b: 1 }, 'c'],
  ['properties', { properties: { a: { type: 'string' } } }, { a: 'x' }, { a: 1 }],
  ['required', { required: ['a'] }, { a: 1 }, {}],
  ['additionalProperties', { properties: { a: {} }, additionalProperties: false }, { a: 1 }, { b: 1 }],
  ['additionalProperties', { additionalProperties: { type: 'string' } }, { b: 'x' }, { b: 1 }],
  ['patternProperties', { patternProperties: { '^x': { type: 'integer' } } }, { xa: 1, y: 'z' }, { xa: 'no' }],
  ['maxProperties', { maxProperties: 1 }, { a: 1 }, { a: 1, b: 2 }],
  ['items', { items: { type: 'integer' } }, [1, 2], [1, 'a']],
  ['minItems', { minItems: 2 }, [1, 2], [1]],
  ['maxItems', { maxItems: 1 }, [1], [1, 2]],
  ['uniqueItems', { uniqueItems: true }, [{ a: [1] }, { a: [2] }], [{ a: [1] }, { a: [1] }]],
  ['minLength', { minLength: 2 }, 'ab', 'a'],
  ['maxLength', { maxLength: 2 }, 'ab', 'abc'],
  ['pattern', { pattern: '^a+$' }, 'aaa', 'ab'],
  ['format', { format: 'date-time' }, '2026-12-08T22:26:35.503Z', '2026-13-08T22:26:35.503Z'],
  ['format', { format: 'uuid' }, '00000000-0000-4000-8000-000000000000', 'nope'],
  ['minimum', { minimum: 1 }, 1, 0],
  ['maximum', { maximum: 1 }, 1, 2],
  ['allOf', { allOf: [{ type: 'integer' }, { minimum: 2 }] }, 3, 1],
  ['anyOf', { anyOf: [{ type: 'null' }, { type: 'integer' }] }, null, 'x'],
  ['not', { not: { type: 'string' } }, 1, 'x'],
  ['if', { if: { required: ['a'] }, then: { required: ['b'] } }, { a: 1, b: 1 }, { a: 1 }],
  ['else', { if: { required: ['a'] }, else: { required: ['c'] } }, { c: 1 }, {}],
  ['true schema', true, 1, undefined],
  ['false schema', false, undefined, 1],
];

for (const [keyword, schema, good, bad] of CASES) {
  test(`AC-2: ${keyword} ${JSON.stringify(schema)} accepts and rejects`, () => {
    checkSchema(schema);
    if (good !== undefined) assert.deepEqual(validate(schema, good), []);
    if (bad !== undefined) assert.ok(validate(schema, bad).length > 0);
  });
}

test('AC-2: annotations are accepted and validate nothing', () => {
  const schema = { $schema: 'x', $id: 'y', $comment: 'c', title: 't', description: 'd', default: 1, examples: [1], type: 'string' };
  checkSchema(schema);
  assert.deepEqual(validate(schema, 'ok'), []);
});

test('AC-2: errors carry a JSON Pointer path and the keyword, never the value', () => {
  const schema = { properties: { 'a/b': { items: { type: 'integer' } } } };
  const errors = validate(schema, { 'a/b': [1, 'secret-value'] });
  assert.deepEqual(errors, [{ path: '/a~1b/1', keyword: 'type' }]);
});

test('AC-2: an unknown keyword or format makes checkSchema throw, naming it and where', () => {
  for (const [schema, word] of [
    [{ $ref: '#/x' }, '$ref'],
    [{ properties: { a: { oneOf: [] } } }, 'oneOf'],
    [{ items: { multipleOf: 2 } }, 'multipleOf'],
    [{ anyOf: [{ type: 'null' }, { dependencies: {} }] }, 'dependencies'],
  ]) assert.throws(() => checkSchema(schema), new RegExp(`unsupported keyword ${word.replace('$', '\\$')}`));
  assert.throws(() => checkSchema({ properties: { a: { format: 'email' } } }), /#\/properties\/a\/format: unsupported format "email"/);
  assert.throws(() => checkSchema({ properties: { a: { oneOf: [] } } }), /#\/properties\/a: /);
});
