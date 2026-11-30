// The plan of a cross-repo task, read from spec.md (## Repositories, ## Contract, ACs grouped by repository). Grammar v2.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';

import { acsByRepo, normalizePlan, otherRepositories, parsePlan, planSummary, validatePlan } from '../factory/lib/plan.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const SPEC = [
  '# Spec: x', '', '## Goal', 'g', '',
  '## Repositories',
  '1. api: provides; add the invoices endpoint; surfaces: security',
  '2. docs: independent; document the endpoint, with a `;` inside; surfaces: none',
  '3. web-app: consumes; show the invoices',
  '',
  '## Contract', 'The API adds `GET /invoices`.', 'The web app reads it. Additive only.', '',
  '## Acceptance criteria',
  '### api', '- AC-1: the endpoint answers.', '- AC-2: it is authenticated.',
  '### docs', '- AC-3: the endpoint is documented.',
  '### web-app', '- AC-4: the list shows.', '',
].join('\n');

const ctx = (extra = {}) => ({
  main: 'web-app',
  related: [{ name: 'api', factory: 'installed' }, { name: 'docs', factory: 'not-installed' }],
  ...extra,
});
const problems = (spec, extra) => validatePlan(parsePlan(spec), ctx(extra));

test('parsePlan returns null for a spec without ## Repositories', () => {
  assert.equal(parsePlan('# Spec: x\n\n## Goal\ng\n\n## Wait\n- a waits for b: pr_merged\n'), null);
  assert.equal(parsePlan(''), null);
  assert.equal(parsePlan(undefined), null);
});

test('parsePlan reads repositories in order, the optional surfaces and the contract', () => {
  const plan = parsePlan(SPEC);
  assert.deepEqual(plan.repositories, [
    { name: 'api', role: 'provides', changes: 'add the invoices endpoint', surfaces: ['security'] },
    { name: 'docs', role: 'independent', changes: 'document the endpoint, with a `;` inside', surfaces: [] },
    { name: 'web-app', role: 'consumes', changes: 'show the invoices' },
  ]);
  assert.equal('surfaces' in plan.repositories[2], false);
  assert.equal(plan.contract, 'The API adds `GET /invoices`.\nThe web app reads it. Additive only.');
  assert.deepEqual(plan.problems, []);
});

test('parsePlan reads a list of surfaces', () => {
  const plan = parsePlan('## Repositories\n1. web-app: independent; x; surfaces: ui, security\n');
  assert.deepEqual(plan.repositories[0].surfaces, ['ui', 'security']);
  assert.deepEqual(plan.problems, []);
});

test('parsePlan accepts backticked names and a missing Contract', () => {
  const plan = parsePlan('## Repositories\n1. `web-app`: independent; x\n');
  assert.equal(plan.repositories[0].name, 'web-app');
  assert.equal(plan.contract, null);
});

test('a legacy "built by" suffix is accepted and ignored, and a ## Wait section is no longer read', () => {
  const legacy = [
    '## Repositories',
    '1. api: provides; add it; built by: own factory',
    '2. web-app: consumes; use it; surfaces: ui; built by: this job',
    '', '## Contract', 'c', '', '## Wait', '- web-app waits for api: pr_merged', 'garbage that would have been a problem',
  ].join('\n');
  const plan = parsePlan(legacy);
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.repositories, [
    { name: 'api', role: 'provides', changes: 'add it' },
    { name: 'web-app', role: 'consumes', changes: 'use it', surfaces: ['ui'] },
  ]);
  assert.equal('waits' in plan, false);
  assert.equal('builtBy' in plan.repositories[0], false);
});

test('parsePlan reports malformed lines instead of dropping them', () => {
  const plan = parsePlan('## Repositories\n1. web-app: owns; x\n2. api provides\n');
  assert.equal(plan.problems.length, 2);
  assert.match(plan.problems[0], /Repositories/);
});

test('validatePlan: a valid plan has no problems', () => {
  assert.deepEqual(problems(SPEC.replace('1. api: provides; add the invoices endpoint; surfaces: security\n2. docs: independent; document the endpoint, with a `;` inside; surfaces: none\n3. web-app', '1. api: provides; add the invoices endpoint; surfaces: security\n2. docs: independent; document the endpoint, with a `;` inside; surfaces: none\n3. web-app')), []);
});

test('validatePlan: unknown repository name', () => {
  assert.match(problems(SPEC.replace('2. docs', '2. wiki').replace('### docs', '### wiki')).join('\n'), /wiki.*not the main repository or a related repository/);
});

test('validatePlan: the main repository must be listed', () => {
  const spec = SPEC.replace('3. web-app: consumes; show the invoices\n', '').replace('### web-app\n- AC-4: the list shows.\n', '');
  assert.match(problems(spec).join('\n'), /main repository web-app is not listed/);
});

test('validatePlan: names that collide after the folder name (pagos-api and pagos_api, or a related name like the main one)', () => {
  const two = ['1. pagos-api: provides; a', '2. pagos_api: consumes; b', '3. web-app: consumes; c'];
  const spec = ['## Repositories', ...two, '', '## Contract', 'c', '', '## Acceptance criteria', '### pagos-api', '- AC-1: a', '### pagos_api', '- AC-2: b', '### web-app', '- AC-3: c', ''].join('\n');
  const related = [{ name: 'pagos-api', factory: 'installed' }, { name: 'pagos_api', factory: 'installed' }];
  assert.match(problems(spec, { related }).join('\n'), /pagos-api and pagos_api would share the folder name pagos-api/);
  const likeMain = ['## Repositories', '1. Web_App: provides; a', '2. web-app: consumes; c', '', '## Contract', 'c', '', '## Acceptance criteria', '### Web_App', '- AC-1: a', '### web-app', '- AC-2: c', ''].join('\n');
  assert.match(problems(likeMain, { related: [{ name: 'Web_App', factory: 'installed' }] }).join('\n'), /would share the folder name web-app/);
});

test('validatePlan: a repository listed twice', () => {
  assert.match(problems(SPEC.replace('2. docs', '2. api')).join('\n'), /api is listed more than once/);
});

test('validatePlan: a related repository named like the main repository is ambiguous', () => {
  assert.match(problems(SPEC, { related: [{ name: 'Web-App' }, { name: 'api' }, { name: 'docs' }] }).join('\n'), /named web-app, like the main repository/);
});

test('validatePlan: providers come first, a consumes line before a provides line is refused', () => {
  const swapped = SPEC.replace('1. api: provides; add the invoices endpoint; surfaces: security\n2. docs: independent; document the endpoint, with a `;` inside; surfaces: none\n3. web-app: consumes; show the invoices', '1. web-app: consumes; show the invoices\n2. docs: independent; document the endpoint, with a `;` inside; surfaces: none\n3. api: provides; add the invoices endpoint; surfaces: security');
  assert.match(problems(swapped).join('\n'), /api.*provides.*before.*web-app.*consumes|providers first/i);
});

test('validatePlan: independent lines may sit anywhere', () => {
  const spec = SPEC.replace('2. docs: independent; document the endpoint, with a `;` inside; surfaces: none\n3. web-app: consumes; show the invoices', '2. web-app: consumes; show the invoices\n3. docs: independent; document the endpoint, with a `;` inside; surfaces: none');
  assert.deepEqual(problems(spec), []);
});

test('validatePlan: a provider or consumer needs a ## Contract', () => {
  assert.match(problems(SPEC.replace(/## Contract[\s\S]*?(?=## Acceptance)/, '')).join('\n'), /## Contract is missing/);
});

test('validatePlan: an unknown surface is refused, none and the known ones are fine', () => {
  assert.match(problems(SPEC.replace('surfaces: security', 'surfaces: ui, billing')).join('\n'), /api.*unknown surface.*billing/i);
  assert.deepEqual(problems(SPEC.replace('surfaces: security', 'surfaces: ui, interaction, security')), []);
});

test('validatePlan: with two or more repositories every AC sits under a repository sub-heading', () => {
  const noGroup = SPEC.replace('### api\n', '');
  assert.match(problems(noGroup).join('\n'), /AC-1.*not under a repository sub-heading/);
  const unknown = SPEC.replace('### docs', '### wiki');
  assert.match(problems(unknown).join('\n'), /wiki.*not a repository of the plan/);
});

test('validatePlan: every repository of the plan has at least one AC', () => {
  const spec = SPEC.replace('### docs\n- AC-3: the endpoint is documented.\n', '');
  assert.match(problems(spec).join('\n'), /docs has no acceptance criteria/);
});

test('validatePlan: AC ids are unique across the spec', () => {
  assert.match(problems(SPEC.replace('AC-3', 'AC-1')).join('\n'), /AC-1 is used more than once/);
});

test('validatePlan: sub-heading names match in any case and with backticks', () => {
  assert.deepEqual(problems(SPEC.replace('### api', '### `API`').replace('### web-app', '### Web-App')), []);
});

test('validatePlan: one repository needs no AC grouping', () => {
  const spec = '## Repositories\n1. web-app: independent; all of it\n\n## Acceptance criteria\n- AC-1: x\n- AC-2: y\n';
  assert.deepEqual(problems(spec), []);
});

test('validatePlan includes the parse problems and refuses an unnamed main repository', () => {
  assert.match(problems('## Repositories\n1. nonsense\n').join('\n'), /Repositories/);
  assert.match(problems(SPEC, { main: null }).join('\n'), /main repository has no name/);
});

test('acsByRepo maps each repository to its AC ids, in order', () => {
  const map = acsByRepo(SPEC);
  assert.deepEqual([...map], [['api', ['AC-1', 'AC-2']], ['docs', ['AC-3']], ['web-app', ['AC-4']]]);
});

test('acsByRepo canonicalizes the keys with the plan names, and ignores ACs outside a sub-heading', () => {
  const spec = SPEC.replace('### api', '### `API`').replace('## Acceptance criteria', '## Acceptance criteria\n- AC-9: loose');
  const map = acsByRepo(spec, ['api', 'docs', 'web-app']);
  assert.deepEqual([...map.keys()], ['api', 'docs', 'web-app']);
  assert.deepEqual(map.get('api'), ['AC-1', 'AC-2']);
  assert.equal(acsByRepo('# nothing').size, 0);
});

test('planSummary keeps the repositories (with surfaces when given) and whether a contract exists', () => {
  assert.deepEqual(planSummary(parsePlan(SPEC)), {
    repositories: [
      { name: 'api', role: 'provides', changes: 'add the invoices endpoint', surfaces: ['security'] },
      { name: 'docs', role: 'independent', changes: 'document the endpoint, with a `;` inside', surfaces: [] },
      { name: 'web-app', role: 'consumes', changes: 'show the invoices' },
    ],
    contract: true,
  });
});

test('otherRepositories lists the repositories other than the main one', () => {
  assert.deepEqual(otherRepositories(parsePlan(SPEC), 'web-app'), ['api', 'docs']);
});

test('the spec-writer role documents the plan grammar v2 and its example parses and validates', () => {
  const text = read('factory/roles/spec-writer.md');
  for (const heading of ['## Repositories', '## Contract']) assert.ok(text.includes(heading), heading);
  assert.match(text, /provides\|consumes\|independent/);
  assert.match(text, /surfaces: /);
  assert.match(text, /### <name>/);
  assert.match(text, /providers? first/i);
  assert.match(text, /additive/i);
  assert.match(text, /three tasks|three steps/i);
  assert.match(text, /`<name>:path\/file\.ext:start-end`/);
  assert.doesNotMatch(text, /built by:|## Wait|pr_merged|hosted job|own factory/i);
  assert.doesNotMatch(text, /smoke|eminzo/i);
  const example = text.match(/```\n(## Repositories\n[\s\S]*?)```/)?.[1];
  assert.ok(example, 'the role has a plan example block');
  const plan = parsePlan(example);
  assert.deepEqual(plan.problems, []);
  assert.ok(plan.repositories.length >= 2 && plan.contract);
  const names = plan.repositories.map((r) => r.name);
  const main = names[names.length - 1];
  assert.deepEqual(validatePlan(plan, { main, related: names.slice(0, -1).map((name) => ({ name })) }), []);
});

test('only the exact headings are plan sections', () => {
  assert.equal(parsePlan('## Repositories in scope\n1. x: y\n'), null);
  assert.equal(parsePlan('### Repositories\n1. web-app: independent; x\n').repositories.length, 1);
  const plan = parsePlan('## Repositories:\n1. web-app: independent; x\n\n## Contracts\n- not a contract\n');
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.contract, null);
});

test('a Repositories section without a numbered line is prose, not a plan', () => {
  assert.equal(parsePlan('## Repositories\nOnly this repository changes.\n- the web app\n'), null);
});

test('indented sub-bullets and continuation lines under a repository line are ignored', () => {
  const plan = parsePlan('## Repositories\n1. api: provides; add it\n   - detail one\n  - detail two\n2. web-app: consumes; use it\n\t- tab detail\n');
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.repositories.map((r) => r.name), ['api', 'web-app']);
});

test('names match case-insensitively and are reported with the canonical name', () => {
  const plan = parsePlan(SPEC.replace('1. api:', '1. API:').replace('2. docs:', '2. Docs:').replace('3. web-app:', '3. Web-App:'));
  assert.deepEqual(validatePlan(plan, ctx()), []);
  const canonical = normalizePlan(plan, ctx());
  assert.deepEqual(canonical.repositories.map((r) => r.name), ['api', 'docs', 'web-app']);
  assert.match(problems(SPEC.replace('2. docs', '2. Api')).join('\n'), /api is listed more than once/);
});

test('the spec-writer role says a repository is one line and indented details are ignored', () => {
  assert.match(read('factory/roles/spec-writer.md'), /one line[^\n]*indented sub-bullets[^\n]*ignored/i);
});
