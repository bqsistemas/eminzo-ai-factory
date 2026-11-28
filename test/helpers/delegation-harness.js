// A throwaway factory for the cross-repo delegation tests: a main repository (acme/shop, issue #7) with related repositories
// (acme/api, acme/docs), a job at spec, and a fake gh that knows every repository (see fake-gh-repos.js). No git remote, no network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fakeGhRepos, issue } from './fake-gh-repos.js';

export const repo = fileURLToPath(new URL('../..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');

export const ID = '007-things';
export const MAIN = 'acme/shop';
export const SPEC = '# Spec: things\n\n## Goal\nDo it.\n\n## Acceptance criteria\n- AC-1: it works.\n';
export const CONTRACT = 'The API adds `GET /things` returning `{ id }` items; additive only.';
const plan = (lines, waits) => ['', '## Repositories', ...lines, '', '## Contract', CONTRACT, '', '## Wait', ...waits, ''].join('\n');

/** api provides, shop consumes: shop waits for api. */
export const PLAN_API = plan(['1. api: provides; add the things endpoint; built by: own factory', '2. shop: consumes; list the things; built by: this job'], ['- shop waits for api: pr_merged']);
/** api provides, docs consumes api, shop consumes docs. */
export const PLAN_CHAIN = plan(['1. api: provides; add the things endpoint; built by: own factory', '2. docs: consumes; document the endpoint; built by: own factory', '3. shop: consumes; list the things; built by: this job'],
  ['- docs waits for api: pr_merged', '- shop waits for docs: pr_merged']);
/** shop provides, api consumes shop: api waits for the origin issue. */
export const PLAN_MAIN_FIRST = plan(['1. shop: provides; expose the things; built by: this job', '2. api: consumes; show them; built by: own factory'], ['- api waits for shop: pr_merged']);
export const PLAN_REUSE = plan(['1. api: provides; add the things endpoint; built by: own factory (reuse #5)', '2. shop: consumes; list the things; built by: this job'], ['- shop waits for api: pr_merged']);
/** api independent: no wait at all. */
export const PLAN_INDEPENDENT = plan(['1. api: independent; tidy the endpoint docs; built by: own factory', '2. shop: independent; list the things; built by: this job'], ['- none']);
export const PLAN_HOSTED = plan(['1. docs: independent; update the docs; built by: hosted job', '2. shop: independent; list the things; built by: this job'], ['- none']);

const FACTORY_LABELS = ['factory', 'factory:needs-info', 'factory:needs-human', 'factory:xs', 'factory:spec-review'];

export function setup({ spec = SPEC + PLAN_API, stage = 'spec', approve = false, repos = {}, state = {}, local, env: extraEnv = {}, team = {}, title = 'List the things', job: jobExtra = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-deleg-'));
  const root = join(dir, 'root');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  const related = [{ repo: 'acme/api', description: 'The API.' }, { repo: 'acme/docs', description: 'The docs.' }];
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), repo: `https://github.com/${MAIN}`, related_repos: related, spec_review: true, ...team }, null, 2));
  if (local) writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify(local(dir)));
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  const job = {
    id: ID, issue: 7, title, pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage, round: 0, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk: 'low', surfaces: [] },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0, ...jobExtra,
  };
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job, null, 2));
  if (spec !== null) writeFileSync(join(jobDir, 'spec.md'), spec);
  const fake = fakeGhRepos(join(dir, 'fake'), {
    main: MAIN,
    repos: {
      [MAIN]: { labels: FACTORY_LABELS, prs: [], issues: [issue(7, { title, body: 'Please list the things.' })] },
      'acme/api': { labels: ['factory'], prs: [], issues: [] },
      'acme/docs': { labels: ['factory'], prs: [], issues: [] },
      ...repos,
    },
    ...state,
  });
  const env = {
    ...process.env, FACTORY_ROOT: root, FACTORY_GH: fake.gh, FACTORY_TRANSCRIPTS: join(dir, 'transcripts'), EMINZO_GH_TIMEOUT_MS: '20000',
    EMINZO_INDEX_PATH: 'off', ...extraEnv,
  };
  const t = {
    dir, root, fake, env, jobDir,
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    raw: () => readFileSync(join(jobDir, 'job.json'), 'utf8'),
    json: () => JSON.parse(readFileSync(join(jobDir, 'job.json'), 'utf8')),
    patch(fn) { const j = t.json(); fn(j); writeFileSync(join(jobDir, 'job.json'), JSON.stringify(j, null, 2)); },
    write: (rel, text) => writeFileSync(join(jobDir, rel), text),
    read: (rel) => readFileSync(join(jobDir, rel), 'utf8'),
    mainIssue: () => fake.repoIssues(MAIN).find((i) => i.number === 7),
    /** The job parked at spec-review and approved by the gh user (the real commands). */
    approved() {
      ok(t.job(ID, 'to', 'spec-review'));
      ok(t.job(ID, 'approve-spec'));
      return t;
    },
  };
  if (approve) t.approved();
  return t;
}

export const ok = (res) => { assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`); return res.stdout.trim(); };
export const refused = (res, pattern) => {
  assert.equal(res.status, 1, `expected a refusal, got: ${res.stdout}\n${res.stderr}`);
  if (pattern) assert.match(res.stderr, pattern);
};
