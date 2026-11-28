// Related repositories phase 4: the plan of a cross-repo task, read from spec.md (## Repositories, ## Contract, ## Wait).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readFileSync } from 'node:fs';

import { normalizePlan, parsePlan, planSummary, validatePlan } from '../factory/lib/plan.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const SPEC = [
  '# Spec: x', '', '## Goal', 'g', '',
  '## Repositories',
  '1. api: provides; add the invoices endpoint; built by: own factory',
  '2. web-app: consumes; show the invoices; built by: this job',
  '3. docs: independent; document the endpoint, with a `;` inside; built by: hosted job',
  '',
  '## Contract', 'The API adds `GET /invoices`.', 'The web app reads it. Additive only.', '',
  '## Wait',
  '- web-app waits for api: pr_merged', '',
  '## Acceptance criteria', '- AC-1: x', '',
].join('\n');

const ctx = (extra = {}) => ({
  main: 'web-app',
  related: [{ name: 'api', factory: 'installed' }, { name: 'docs', factory: 'not-installed' }],
  ...extra,
});

test('parsePlan returns null for a spec without ## Repositories', () => {
  assert.equal(parsePlan('# Spec: x\n\n## Goal\ng\n\n## Wait\n- a waits for b: pr_merged\n'), null);
  assert.equal(parsePlan(''), null);
  assert.equal(parsePlan(undefined), null);
});

test('parsePlan reads repositories in order, the contract and the waits', () => {
  const plan = parsePlan(SPEC);
  assert.deepEqual(plan.repositories, [
    { name: 'api', role: 'provides', changes: 'add the invoices endpoint', builtBy: 'own-factory' },
    { name: 'web-app', role: 'consumes', changes: 'show the invoices', builtBy: 'this-job' },
    { name: 'docs', role: 'independent', changes: 'document the endpoint, with a `;` inside', builtBy: 'hosted-job' },
  ]);
  assert.equal(plan.contract, 'The API adds `GET /invoices`.\nThe web app reads it. Additive only.');
  assert.deepEqual(plan.waits, [{ consumer: 'web-app', provider: 'api', condition: 'pr_merged' }]);
  assert.deepEqual(plan.problems, []);
});

test('parsePlan accepts backticked names and a missing Contract or Wait', () => {
  const plan = parsePlan('## Repositories\n1. `web-app`: independent; x; built by: this job\n');
  assert.equal(plan.repositories[0].name, 'web-app');
  assert.equal(plan.contract, null);
  assert.deepEqual(plan.waits, []);
  assert.deepEqual(parsePlan('## Repositories\n1. web-app: independent; x; built by: this job\n\n## Wait\n- none\n').problems, []);
});

test('parsePlan reports malformed lines instead of dropping them', () => {
  const plan = parsePlan('## Repositories\n1. web-app: owns; x; built by: this job\n2. api provides\n\n## Wait\n- web-app needs api\n');
  assert.equal(plan.problems.length, 3);
  assert.match(plan.problems[0], /Repositories/);
});

test('validatePlan: a valid plan has no problems', () => {
  assert.deepEqual(validatePlan(parsePlan(SPEC), ctx()), []);
});

test('validatePlan: unknown repository name', () => {
  const plan = parsePlan(SPEC.replace('3. docs', '3. wiki'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /wiki.*not the main repository or a related repository/);
});

test('validatePlan: the main repository must be listed', () => {
  const plan = parsePlan(SPEC.replace('2. web-app: consumes; show the invoices; built by: this job\n', '').replace('- web-app waits for api: pr_merged', '- docs waits for api: pr_merged'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /main repository web-app is not listed/);
});

test('validatePlan: a repository listed twice', () => {
  const plan = parsePlan(SPEC.replace('3. docs', '3. api'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /api is listed more than once/);
});

test('validatePlan: waits must name listed repositories', () => {
  const plan = parsePlan(SPEC.replace('web-app waits for api', 'web-app waits for billing'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /billing.*not listed/);
});

test('validatePlan: a cycle between waits', () => {
  const plan = parsePlan(`${SPEC}\n`.replace('- web-app waits for api: pr_merged', '- web-app waits for api: pr_merged\n- api waits for web-app: pr_merged'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /cycle/);
});

test('validatePlan: a repository cannot wait for itself', () => {
  const plan = parsePlan(SPEC.replace('web-app waits for api', 'api waits for api'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /cycle|itself/);
});

test('validatePlan: the only wait condition is pr_merged', () => {
  const plan = parsePlan(SPEC.replace('api: pr_merged', 'api: deployed'));
  assert.match(validatePlan(plan, ctx()).join('\n'), /condition "deployed".*pr_merged/);
});

test('validatePlan: the provider is listed before its consumer', () => {
  const swapped = SPEC.replace('1. api: provides; add the invoices endpoint; built by: own factory\n2. web-app: consumes; show the invoices; built by: this job', '1. web-app: consumes; show the invoices; built by: this job\n2. api: provides; add the invoices endpoint; built by: own factory');
  assert.match(validatePlan(parsePlan(swapped), ctx()).join('\n'), /api.*before.*web-app/);
});

test('validatePlan: own factory needs an installed factory, hosted job a repository without one', () => {
  const own = validatePlan(parsePlan(SPEC), ctx({ related: [{ name: 'api', factory: 'not-installed' }, { name: 'docs', factory: 'not-installed' }] }));
  assert.match(own.join('\n'), /api.*own factory.*no factory/);
  const hosted = validatePlan(parsePlan(SPEC), ctx({ related: [{ name: 'api', factory: 'installed' }, { name: 'docs', factory: 'installed' }] }));
  assert.match(hosted.join('\n'), /docs.*hosted job.*has its own factory/);
});

test('validatePlan: an unknown factory status (no checkout) is not checked', () => {
  assert.deepEqual(validatePlan(parsePlan(SPEC), ctx({ related: [{ name: 'api' }, { name: 'docs' }] })), []);
});

test('validatePlan: the main repository is built by this job and no other repository is', () => {
  const main = parsePlan(SPEC.replace('show the invoices; built by: this job', 'show the invoices; built by: own factory'));
  assert.match(validatePlan(main, ctx()).join('\n'), /web-app.*this job/);
  const other = parsePlan(SPEC.replace('add the invoices endpoint; built by: own factory', 'add the invoices endpoint; built by: this job'));
  assert.match(validatePlan(other, ctx()).join('\n'), /api.*cannot be built by this job/);
});

test('validatePlan includes the parse problems and refuses an unnamed main repository', () => {
  assert.match(validatePlan(parsePlan('## Repositories\n1. nonsense\n'), ctx()).join('\n'), /Repositories/);
  assert.match(validatePlan(parsePlan(SPEC), ctx({ main: null })).join('\n'), /main repository has no name/);
});

test('planSummary keeps the repositories, the waits and whether a contract exists', () => {
  assert.deepEqual(planSummary(parsePlan(SPEC)), {
    repositories: parsePlan(SPEC).repositories,
    waits: [{ consumer: 'web-app', provider: 'api', condition: 'pr_merged' }],
    contract: true,
  });
});

test('validatePlan: a provider or consumer needs a ## Contract', () => {
  const plan = parsePlan(SPEC.replace(/## Contract[\s\S]*?(?=## Wait)/, ''));
  assert.match(validatePlan(plan, ctx()).join('\n'), /## Contract is missing/);
});

test('the spec-writer role documents the plan sections with a grammar the parser accepts', () => {
  const text = read('factory/roles/spec-writer.md');
  for (const heading of ['## Repositories', '## Contract', '## Wait']) assert.ok(text.includes(heading), heading);
  assert.match(text, /provides\|consumes\|independent/);
  assert.match(text, /built by: own factory\|hosted job\|this job/);
  assert.match(text, /waits for <provider>: pr_merged/);
  assert.match(text, /additive/i);
  assert.match(text, /three tasks|three steps/i);
  assert.match(text, /`<name>:path\/file\.ext:start-end`/);
  assert.doesNotMatch(text, /smoke|eminzo/i);
  const example = text.match(/```\n(## Repositories\n[\s\S]*?)```/)?.[1];
  assert.ok(example, 'the role has a plan example block');
  const plan = parsePlan(example);
  assert.deepEqual(plan.problems, []);
  assert.ok(plan.repositories.length >= 2 && plan.waits.length >= 1 && plan.contract);
});


test('only the exact headings are plan sections', () => {
  assert.equal(parsePlan('## Repositories in scope\n1. x: y\n'), null);
  assert.equal(parsePlan('### Repositories\n1. web-app: independent; x; built by: this job\n').repositories.length, 1);
  const plan = parsePlan('## Repositories:\n1. web-app: independent; x; built by: this job\n\n## Waiting for review\n- not a wait\n\n## Contracts\n- not a contract\n');
  assert.deepEqual(plan.problems, []);
  assert.equal(plan.contract, null);
  assert.deepEqual(plan.waits, []);
});

test('a Repositories section without a numbered line is prose, not a plan', () => {
  assert.equal(parsePlan('## Repositories\nOnly this repository changes.\n- the web app\n'), null);
});

test('indented sub-bullets and continuation lines under a repository line are ignored', () => {
  const plan = parsePlan('## Repositories\n1. api: provides; add it; built by: own factory\n   - detail one\n  - detail two\n2. web-app: consumes; use it; built by: this job\n\t- tab detail\n');
  assert.deepEqual(plan.problems, []);
  assert.deepEqual(plan.repositories.map((r) => r.name), ['api', 'web-app']);
});

test('names match case-insensitively and are reported with the canonical name', () => {
  const plan = parsePlan(SPEC.replace('1. api:', '1. API:').replace('waits for api', 'waits for Api').replace('2. web-app:', '2. Web-App:').replace('- web-app waits', '- WEB-APP waits'));
  assert.deepEqual(validatePlan(plan, ctx()), []);
  const canonical = normalizePlan(plan, ctx());
  assert.deepEqual(canonical.repositories.map((r) => r.name), ['api', 'web-app', 'docs']);
  assert.deepEqual(canonical.waits, [{ consumer: 'web-app', provider: 'api', condition: 'pr_merged' }]);
  assert.match(validatePlan(parsePlan(SPEC.replace('3. docs', '3. Api')), ctx()).join('\n'), /api is listed more than once/);
});

test('the spec-writer role says a repository is one line and indented details are ignored', () => {
  assert.match(read('factory/roles/spec-writer.md'), /one line[^\n]*indented sub-bullets[^\n]*ignored/i);
});
