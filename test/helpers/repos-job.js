// A multi-repository job for the engine tests: a main repository `acme/tienda-web` (a real git repo with a bare origin and
// the job's own worktree), related checkouts built by related-checkout.js, and a job at spec-review whose plan the person approved.
// The engine runs for real (`factory/bin/job`); gh is a stub that answers nothing the build entry needs.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fakeGhRepos } from './fake-gh-repos.js';
import { GIT_ENV, git, relatedCheckout } from './related-checkout.js';
import { tempDir } from './tmp.js';
import { tempHomeEnv } from './temp-home.js';

export { git };
export const repo = fileURLToPath(new URL('../..', import.meta.url));
export const ID = '312-payment-history';
export const MAIN = 'tienda-web';
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');

export const SPEC = [
  '# Spec: payment history', '', '## Goal', 'Show the detail.', '',
  '## Repositories',
  '1. api: provides; add GET /payments/{id}/detail; surfaces: security',
  '2. docs: consumes; document the payment history',
  `3. ${MAIN}: consumes; show the detail in the history; surfaces: ui`,
  '', '## Contract', 'api adds GET /payments/{id}/detail; additive only.', '',
  '## Acceptance criteria',
  '### api', '- AC-1: the endpoint answers.', '- AC-2: it is authorised.',
  '### docs', '- AC-3: the page exists.',
  `### ${MAIN}`, '- AC-4: the history shows it.', '',
].join('\n');

/**
 * @param {{ related?: { name: string, options?: object }[], spec?: string, stage?: string, approved?: boolean }} options
 *   `related`: the checkouts to create, in `related_repos` order (default `api` with a factory and `docs` without one).
 *   A name listed here but with `options.skip` has an entry in related_repos and no checkout on disk.
 *   `ghState`: a state for fake-gh-repos.js (`repos`, `tokens`, `fail`...). The gh is then that stateful fake, which knows every repository
 *   (main: acme/tienda-web), and `fake` is returned for its calls and state; without it gh is the small stub below.
 */
export function setup({ related = [{ name: 'api', options: { factory: true } }, { name: 'docs' }], spec = SPEC, stage = 'spec-review', approved = true, localOverride, ghState } = {}) {
  const dir = tempDir('factory-multi-');
  const shared = join(dir, 'related');
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'root');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'factory/jobs/\nfactory/board.json\nfactory/config.local.json\n.worktrees/\n');
  const checkouts = {};
  let env = { ...process.env, ...GIT_ENV, ...tempHomeEnv(dir) };
  const entries = [];
  for (const { name, options = {} } of related) {
    entries.push({ repo: `acme/${name}`, description: `The ${name} repository.` });
    if (options.skip) continue;
    const c = relatedCheckout({ name, dir: shared, ...options });
    checkouts[c.slug] = c.local;
    env = { ...env, ...c.env };
  }
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main', repo: `https://github.com/acme/${MAIN}`, related_repos: entries, spec_review: false }, null, 2));
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: localOverride ?? checkouts }));
  writeFileSync(join(root, 'app.txt'), 'v1\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'fetch', '-q', 'origin');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'origin/main');
  const jobDir = join(root, 'factory/jobs', ID);
  writeFileSync(join(jobDir, 'spec.md'), spec);
  const sha256 = createHash('sha256').update(spec).digest('hex');
  const job = {
    id: ID, issue: 312, title: 'payment history', pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage, round: 0, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk: 'low', surfaces: ['ui'] },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0,
    ...(stage === 'spec-review' ? { spec_posted: { sha256, at: new Date().toISOString() }, ...(approved ? { spec_approval: { sha256, by: 'alice', at: new Date().toISOString() } } : {}) } : {}),
  };
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job, null, 2));
  const fake = ghState ? fakeGhRepos(join(dir, 'gh-fake'), { main: `acme/${MAIN}`, ...ghState, repos: { [`acme/${MAIN}`]: { labels: ['factory'], issues: [], prs: [] }, ...ghState.repos } }) : null;
  const gh = fake ? fake.gh : join(dir, 'gh');
  if (!fake) writeFileSync(gh, `#!${process.execPath}
const [a, b] = process.argv.slice(2);
if (a === 'pr' && b === 'view') process.stdout.write(JSON.stringify({ state: process.env.FAKE_PR_STATE || 'OPEN' }));
else if (a === 'issue' && b === 'comment') process.exit(0);
else if (a === 'pr' && b === 'list') process.stdout.write(process.env.FAKE_PR_LIST || '[]');
else { process.stderr.write('unexpected gh call: ' + process.argv.slice(2).join(' ') + '\\n'); process.exit(1); }
`);
  if (!fake) chmodSync(gh, 0o755);
  env = { ...env, FACTORY_ROOT: root, FACTORY_GH: gh, FACTORY_TRANSCRIPTS: join(dir, 'transcripts') };
  const jobPath = join(jobDir, 'job.json');
  return {
    dir, root, origin, worktree, jobDir, env, shared, fake,
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    jobWith: (extra, ...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env: { ...env, ...extra } }),
    raw: () => readFileSync(jobPath, 'utf8'),
    json: () => JSON.parse(readFileSync(jobPath, 'utf8')),
    patch(fn) { const j = JSON.parse(readFileSync(jobPath, 'utf8')); fn(j); writeFileSync(jobPath, JSON.stringify(j, null, 2)); },
    wt: (name) => join(root, '.worktrees/repos', name, ID),
    checkout: (name) => checkouts[`acme/${name}`]?.path,
    exists: existsSync,
  };
}

export const ok = (res) => { if (res.status !== 0) throw new Error(`expected success:\n${res.stdout}\n${res.stderr}`); return res.stdout.trim(); };
export const refused = (res, pattern) => {
  if (res.status !== 1) throw new Error(`expected a refusal, got ${res.status}:\n${res.stdout}\n${res.stderr}`);
  if (pattern && !pattern.test(res.stderr)) throw new Error(`refusal does not match ${pattern}:\n${res.stderr}`);
};

let shipped = 0;
/**
 * What a builder does before `to gate`: one new commit in a worktree of the job (the main one by default), pushed to its remote. The
 * engine reads the round's change from git, so a fixture that moves build>gate has to make real work first.
 */
export function ship(t, dir = t.worktree) {
  shipped += 1;
  // A change to the file the main repository has (no added file, so an xs job stays inside its limits); a new file elsewhere.
  if (existsSync(join(dir, 'app.txt'))) appendFileSync(join(dir, 'app.txt'), `work ${shipped}\n`);
  else writeFileSync(join(dir, `work-${shipped}.txt`), `${shipped}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `feat: work ${shipped}`);
  const res = spawnSync('git', ['push', '-q', '-u', 'origin', `factory/${ID}`], { cwd: dir, env: t.env, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(res.stderr);
}
