// Related repositories phase 4: a spec whose plan asks work from another repository always goes to spec review,
// whatever spec_review says; an invalid plan is refused; a spec without a plan behaves as before.
// Each test builds a throwaway FACTORY_ROOT with a fake gh; no network, no git remote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');
const ID = '007-plan';
const MAIN = 'eminzo-ai-factory';
const SPEC = '# Spec: x\n\n## Goal\nDo it.\n';
const ACS = '\n## Acceptance criteria\n- AC-1: it works.\n';
const GROUPED = `\n## Acceptance criteria\n### api\n- AC-1: it works.\n### ${MAIN}\n- AC-2: it is used.\n`;
const PLAN = [
  '', '## Repositories',
  '1. api: provides; add the endpoint',
  `2. ${MAIN}: consumes; use the endpoint; surfaces: ui`,
  '', '## Contract', 'The API adds `GET /things`; additive only.', GROUPED,
].join('\n');
const RELATED = [{ repo: 'acme/api', description: 'The API.' }, { repo: 'acme/docs', description: 'The docs.' }];

// CommonJS on purpose: the temp folder has no package.json.
const fakeGh = (stateFile, logFile) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const entry = { args };
if (flag('--body-file') !== undefined) entry.body = fs.readFileSync(flag('--body-file'), 'utf8');
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + '\\n');
const save = () => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state, null, 2));
const fail = (msg) => { process.stderr.write(msg + '\\n'); process.exit(1); };
const [a, b] = args;
if (a === 'api' && b === 'user') {
  if (state.apiFails) fail('HTTP 401');
  process.stdout.write(state.viewer + '\\n');
} else if (a === 'issue' && b === 'comment') {
  state.comments.push(entry.body); save();
} else if (a === 'issue' && b === 'edit') {
  const add = flag('--add-label');
  const remove = flag('--remove-label');
  if (add) { if (!state.known.includes(add)) fail("could not add label: '" + add + "' not found"); state.labels.push(add); }
  if (remove) state.labels = state.labels.filter((l) => l !== remove);
  save();
} else fail('unexpected gh call: ' + args.join(' '));
`;

function setup({ team = {}, local, risk = 'low', stage = 'spec', spec = SPEC + PLAN, intake, localRelated, intakeRepositories } = {}) {
  const dir = tempDir('factory-plan-');
  const root = join(dir, 'root');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main', related_repos: RELATED, ...team }, null, 2));
  const localConfig = { ...(local ?? {}), ...(localRelated ? { related_checkouts: localRelated } : {}) };
  if (Object.keys(localConfig).length) writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify(localConfig));
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  const job = {
    id: ID, issue: 7, title: 'x', pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage, round: 0, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk, surfaces: [], ...(intakeRepositories ? { repositories: intakeRepositories } : {}) },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0,
  };
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job, null, 2));
  if (spec !== null) writeFileSync(join(jobDir, 'spec.md'), spec);
  if (intake) writeFileSync(join(jobDir, 'intake.md'), intake);
  const stateFile = join(dir, 'gh-state.json');
  const logFile = join(dir, 'gh-log.jsonl');
  const gh = join(dir, 'gh');
  writeFileSync(stateFile, JSON.stringify({ viewer: 'alice', comments: [], labels: [], known: ['factory', 'factory:needs-info', 'factory:needs-human', 'factory:xs', 'factory:spec-review'] }));
  writeFileSync(logFile, '');
  writeFileSync(gh, fakeGh(stateFile, logFile));
  chmodSync(gh, 0o755);
  const env = { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root, FACTORY_GH: gh, FACTORY_TRANSCRIPTS: join(dir, 'transcripts') };
  return {
    dir,
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    raw: () => readFileSync(join(jobDir, 'job.json'), 'utf8'),
    json: () => JSON.parse(readFileSync(join(jobDir, 'job.json'), 'utf8')),
    calls: () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

const ok = (res) => { assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`); return res.stdout.trim(); };
const refused = (res, pattern) => {
  assert.equal(res.status, 1, `expected a refusal, got: ${res.stdout}\n${res.stderr}`);
  if (pattern) assert.match(res.stderr, pattern);
};

for (const [label, opts] of [
  ['spec_review false in the team config', { team: { spec_review: false } }],
  ['spec_review false in config.local.json', { team: { spec_review: true }, local: { spec_review: false } }],
  ['spec_review only for high risk and a low-risk job', { team: { spec_review: ['high'] } }],
  ['no spec_review key at all', {}],
]) {
  test(`a plan that asks work from another repository refuses spec to build without approval (${label})`, () => {
    const t = setup(opts);
    const before = t.raw();
    refused(t.job(ID, 'to', 'build'), /another repository.*api.*approve/s);
    assert.equal(t.raw(), before);
    assert.deepEqual(t.calls(), []);
  });
}

test('spec to spec-review is allowed even when spec_review is off, and the plan is stored in job.json', () => {
  const t = setup({ team: { spec_review: false } });
  assert.equal(ok(t.job(ID, 'to', 'spec-review')), `${ID} spec-review`);
  const job = t.json();
  assert.equal(job.stage, 'spec-review');
  assert.deepEqual(job.plan.repositories, [{ name: 'api', role: 'provides', changes: 'add the endpoint' }, { name: MAIN, role: 'consumes', changes: 'use the endpoint', surfaces: ['ui'] }]);
  assert.equal('waits' in job.plan, false);
  assert.equal(job.plan.contract, true);
  assert.equal(t.calls().some((c) => c.args[1] === 'comment'), true);
});

test('after approve-spec the build needs a checkout of every related repository: without one it is refused, naming it, and the approval stays', () => {
  const t = setup({ team: { spec_review: false } });
  ok(t.job(ID, 'to', 'spec-review'));
  refused(t.job(ID, 'to', 'build'), /not approved/);
  ok(t.job(ID, 'approve-spec'));
  const approved = t.raw();
  refused(t.job(ID, 'to', 'build'), /api: no checkout of acme\/api on this machine.*related_checkouts/s);
  assert.equal(t.raw(), approved, 'a refused move writes nothing');
  assert.ok(t.json().spec_approval);
  assert.equal(t.json().stage, 'spec-review');
});

test('a spec without the plan sections behaves exactly as today', () => {
  const t = setup({ team: { spec_review: false }, spec: SPEC + ACS });
  refused(t.job(ID, 'to', 'spec-review'), /to build/);
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  assert.equal('plan' in t.json(), false);
});

test('a plan that lists only the main repository does not force a review', () => {
  const spec = `${SPEC}\n## Repositories\n1. ${MAIN}: independent; everything\n${ACS}`;
  const t = setup({ team: { spec_review: false }, spec });
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  assert.equal(t.json().plan.repositories.length, 1);
});

test('an invalid plan is refused with the problems, on both transitions', () => {
  const spec = SPEC + PLAN.replace('1. api:', '1. nowhere:').replace('### api', '### nowhere');
  const t = setup({ team: { spec_review: false }, spec });
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), /plan in spec\.md is not valid.*nowhere/s);
  refused(t.job(ID, 'to', 'spec-review'), /plan in spec\.md is not valid.*nowhere/s);
  assert.equal(t.raw(), before);
});

test('the spec must carry the plan when intake marked a repository change', () => {
  const intake = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: s\n\nx\n\n## Repositories\n- api: change\n';
  const intakeRepositories = [{ name: 'api', access: 'change' }];
  const t = setup({ team: { spec_review: false }, spec: SPEC + ACS, intake, intakeRepositories });
  refused(t.job(ID, 'to', 'build'), /intake marked api to change.*## Repositories/s);
  const unlisted = setup({ team: { spec_review: false }, spec: `${SPEC}\n## Repositories\n1. ${MAIN}: independent; x\n${ACS}`, intake, intakeRepositories });
  refused(unlisted.job(ID, 'to', 'build'), /does not list it/);
});

test('intake names must be related repositories: an unknown one is refused at intake', () => {
  const intake = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: s\n\nx\n\n## Repositories\n- nope: change\n';
  const t = setup({ stage: 'intake', spec: null, intake });
  refused(t.job(ID, 'to', 'spec'), /nope.*related/s);
});

test('a related repository named like the main repository cannot evade the forced approval', () => {
  const team = { spec_review: false, related_repos: [{ repo: `other/${MAIN}`, description: 'A namesake.' }] };
  // The namesake is only reachable by its slug, so the short name is the main repository.
  const evade = setup({ team, spec: `${SPEC}\n## Repositories\n1. ${MAIN}: independent; x\n2. other/${MAIN}: independent; y\n\n## Acceptance criteria\n### ${MAIN}\n- AC-1: x\n### other/${MAIN}\n- AC-2: y\n` });
  refused(evade.job(ID, 'to', 'build'), /another repository \(other\/eminzo-ai-factory\).*approve/s);
  const main = setup({ team, spec: `${SPEC}\n## Repositories\n1. ${MAIN}: independent; x\n${ACS}` });
  assert.equal(ok(main.job(ID, 'to', 'build')), `${ID} build`);
});

test('prose under a look-alike heading never refuses the spec', () => {
  const t = setup({ team: { spec_review: false }, spec: `${SPEC}\n## Repositories in scope\n- only this one\n\n## Waiting\n- nothing\n${ACS}` });
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
});

test('the guard still refuses a prose-only section when intake marked a repository change', () => {
  const intake = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: s\n\nx\n\n## Repositories\n- api: change\n';
  const t = setup({ team: { spec_review: false }, spec: `${SPEC}\n## Repositories\nOnly this repository.\n${ACS}`, intake, intakeRepositories: [{ name: 'api', access: 'change' }] });
  refused(t.job(ID, 'to', 'build'), /intake marked api to change/);
});

test('names are case-insensitive: the plan is stored with the canonical names', () => {
  const t = setup({ team: { spec_review: false }, spec: SPEC + PLAN.replace('1. api:', '1. API:') });
  ok(t.job(ID, 'to', 'spec-review'));
  assert.deepEqual(t.json().plan.repositories.map((r) => r.name), ['api', MAIN]);
});

test('intake names match related repositories case-insensitively', () => {
  const intake = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: s\n\nx\n\n## Repositories\n- API: change\n- nope: read\n';
  const t = setup({ stage: 'intake', spec: null, intake });
  refused(t.job(ID, 'to', 'spec'), /nope/);
});

test('a plan of two repositories needs its ACs grouped by repository, and says which are missing', () => {
  const t = setup({ team: { spec_review: false }, spec: SPEC + PLAN.replace(GROUPED, ACS) });
  const before = t.raw();
  refused(t.job(ID, 'to', 'spec-review'), /AC-1 is not under a repository sub-heading/);
  assert.equal(t.raw(), before);
});

test('a spec written under the older grammar (built by, ## Wait) still parses', () => {
  const legacy = PLAN.replace('add the endpoint', 'add the endpoint; built by: own factory').replace('\n## Contract', `\n## Wait\n- ${MAIN} waits for api: pr_merged\n\n## Contract`);
  const t = setup({ team: { spec_review: false }, spec: SPEC + legacy });
  ok(t.job(ID, 'to', 'spec-review'));
  assert.deepEqual(t.json().plan.repositories.map((r) => r.name), ['api', MAIN]);
});
