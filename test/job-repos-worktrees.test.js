// Build entry of a multi-repository job: one worktree per plan repository under <main>/.worktrees/repos/<name>/<id>, the `repos`
// entries in plan order, the refusals that leave nothing behind, the redo reconcile and the cleanup at the end of the job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ID, MAIN, SPEC, git, ok, refused, setup } from './helpers/repos-job.js';
import { relatedCheckout } from './helpers/related-checkout.js';
import { branchOnRemote, createRepoWorktree, defaultBranch, isUnderReposRoot, nameSlug, removeRepoWorktree, repoWorktree } from '../factory/lib/repos.js';
import { remoteFor } from '../factory/lib/related.js';

const names = (job) => job.repos.map((r) => r.name);

test('spec-review to build makes one worktree per plan repository and records repos in plan order, the main one included', () => {
  const t = setup();
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  const job = t.json();
  assert.equal(job.stage, 'build');
  assert.equal(job.round, 1);
  assert.deepEqual(names(job), ['api', 'docs', MAIN]);
  const [api, docs, main] = job.repos;
  assert.equal(api.slug, 'acme/api');
  assert.equal(api.role, 'provides');
  assert.deepEqual(api.surfaces, ['security']);
  assert.deepEqual(api.acs, ['AC-1', 'AC-2']);
  assert.equal(api.factory, 'installed');
  assert.equal(api.checkout, t.checkout('api'));
  assert.equal(api.worktree, t.wt('api'));
  assert.equal(api.branch, `factory/${ID}`);
  assert.equal(api.remote, 'origin');
  assert.equal(api.base, 'origin/main');
  assert.equal(api.base_branch, 'main');
  assert.equal(docs.factory, 'not-installed');
  assert.equal('surfaces' in docs, false);
  assert.deepEqual(docs.acs, ['AC-3']);
  assert.equal(main.main, true);
  assert.equal(main.slug, `acme/${MAIN}`);
  assert.deepEqual(main.surfaces, ['ui']);
  assert.deepEqual(main.acs, ['AC-4']);
  for (const key of ['worktree', 'branch', 'pr', 'gate', 'checkout']) assert.equal(key in main, false, `the main entry holds no ${key}`);
  for (const name of ['api', 'docs']) {
    assert.equal(git(t.wt(name), 'rev-parse', '--abbrev-ref', 'HEAD'), `factory/${ID}`);
    assert.equal(git(t.wt(name), 'rev-parse', 'HEAD'), git(t.checkout(name), 'rev-parse', 'origin/main'));
  }
});

test('the base of a related repository with a factory is the branch of its own config; without one it is the default branch', () => {
  const t = setup({ related: [{ name: 'api', options: { factory: 'develop', extraBranches: ['develop'] } }, { name: 'docs', options: { base: 'trunk' } }] });
  ok(t.job(ID, 'to', 'build'));
  const [api, docs] = t.json().repos;
  assert.equal(api.base, 'origin/develop');
  assert.equal(api.base_branch, 'develop');
  assert.equal(docs.base, 'origin/trunk');
  assert.equal(docs.base_branch, 'trunk');
});

test('a related checkout whose remote is not called origin is fetched, branched from and recorded through that remote', () => {
  const t = setup({ related: [{ name: 'api', options: { remote: 'upstream' } }, { name: 'docs' }] });
  ok(t.job(ID, 'to', 'build'));
  const api = t.json().repos[0];
  assert.equal(api.remote, 'upstream');
  assert.equal(api.base, 'upstream/main');
  assert.equal(existsSync(t.wt('api')), true);
});

test('a plan of one repository (only the main one) records no repos and makes no worktree', () => {
  const spec = `${SPEC.split('## Repositories')[0]}## Repositories\n1. ${MAIN}: independent; everything\n\n## Acceptance criteria\n- AC-1: it works.\n`;
  const t = setup({ spec });
  ok(t.job(ID, 'to', 'build'));
  assert.equal('repos' in t.json(), false);
  assert.equal(existsSync(join(t.root, '.worktrees/repos')), false);
});

test('a missing checkout is refused naming the repository, with nothing written, no worktree and the approval kept', () => {
  const t = setup({ related: [{ name: 'api', options: { factory: true } }, { name: 'docs', options: { skip: true } }] });
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), /docs: no checkout of acme\/docs on this machine.*related_checkouts/s);
  assert.equal(t.raw(), before);
  assert.equal(existsSync(join(t.root, '.worktrees/repos')), false);
  assert.ok(t.json().spec_approval);
});

test('a checkout that belongs to another repository is refused', () => {
  const other = relatedCheckout({ name: 'elsewhere' });
  const t = setup({ related: [{ name: 'api', options: { skip: true } }, { name: 'docs' }], localOverride: { 'acme/api': { path: other.path }, 'acme/docs': undefined } });
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), /api: the folder set for acme\/api in related_checkouts is not a checkout of it/);
  assert.equal(t.raw(), before);
  assert.equal(existsSync(join(t.root, '.worktrees/repos')), false);
});

test('a related repository without a factory is fine at build entry: its checks are generated later', () => {
  const t = setup({ related: [{ name: 'api' }, { name: 'docs' }] });
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  assert.deepEqual(t.json().repos.map((r) => r.factory ?? null), ['not-installed', 'not-installed', null]);
});

test('a branch factory/<id> already on the related remote, with no entry for it in the job, is refused and nothing is created', () => {
  const t = setup();
  const docs = t.checkout('docs');
  Object.assign(process.env, { GIT_SSH_COMMAND: t.env.GIT_SSH_COMMAND, FAKE_GIT_ORIGINS: t.env.FAKE_GIT_ORIGINS });
  git(docs, 'push', 'origin', `main:refs/heads/factory/${ID}`);
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), new RegExp(`docs: .*factory/${ID} already exists on origin`, 's'));
  assert.equal(t.raw(), before);
  assert.equal(existsSync(join(t.root, '.worktrees/repos')), false);
});

test('a failure while making a worktree removes the ones made in this call', () => {
  const t = setup();
  // The branch is checked out in another worktree of docs, so `git worktree add` for the job fails after api's was made.
  const taken = join(t.dir, 'taken');
  git(t.checkout('docs'), 'worktree', 'add', '-q', '-b', `factory/${ID}`, taken, 'origin/main');
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), /could not create the worktree/);
  assert.equal(t.raw(), before);
  assert.equal(existsSync(t.wt('api')), false);
  assert.equal(git(t.checkout('api'), 'worktree', 'list').includes('.worktrees'), false);
  assert.equal(git(t.checkout('api'), 'branch', '--list', `factory/${ID}`), '', 'the branch this call made is gone too');
});

/** A redo: the spec is rewritten and the person approves it again, so the job is at spec-review with an approval of the new spec. */
function redo(t, spec) {
  writeFileSync(join(t.jobDir, 'spec.md'), spec);
  const sha256 = createHash('sha256').update(spec).digest('hex');
  t.patch((j) => { j.stage = 'spec-review'; j.spec_posted = { sha256, at: j.spec_posted?.at }; j.spec_approval = { sha256, by: 'alice', at: j.spec_posted.at }; });
}

const plan = (lines, acs) => `# Spec\n\n## Repositories\n${lines.join('\n')}\n\n## Contract\napi adds an endpoint; additive only.\n\n## Acceptance criteria\n${acs}\n`;
const TWO = plan(['1. api: provides; add the endpoint', `2. ${MAIN}: consumes; use it`], `### api\n- AC-1: x\n### ${MAIN}\n- AC-4: y`);

test('a redo that adds a repository to the plan makes its worktree and entry, and keeps the others', () => {
  const t = setup({ spec: TWO });
  ok(t.job(ID, 'to', 'build'));
  assert.deepEqual(names(t.json()), ['api', MAIN]);
  const apiHead = git(t.wt('api'), 'rev-parse', 'HEAD');
  t.patch((j) => { j.stage = 'needs-human'; });
  redo(t, SPEC);
  ok(t.job(ID, 'to', 'build'));
  const job = t.json();
  assert.deepEqual(names(job), ['api', 'docs', MAIN]);
  assert.equal(existsSync(t.wt('docs')), true);
  assert.equal(git(t.wt('api'), 'rev-parse', 'HEAD'), apiHead);
});

test('a redo that drops a repository without a pull request removes its worktree and entry', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  redo(t, TWO);
  ok(t.job(ID, 'to', 'build'));
  assert.deepEqual(names(t.json()), ['api', MAIN]);
  assert.equal(existsSync(t.wt('docs')), false);
  assert.equal(existsSync(t.wt('api')), true);
});

test('a redo that drops a repository that has a pull request is refused and nothing changes', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  t.patch((j) => { j.repos.find((r) => r.name === 'docs').pr = 23; });
  redo(t, TWO);
  const before = t.raw();
  refused(t.job(ID, 'to', 'build'), /the plan drops docs, which has PR #23: close it, then run to build again/);
  assert.equal(t.raw(), before);
  assert.equal(existsSync(t.wt('docs')), true);
});

test('a redo that leaves only the main repository removes the others and the repos key', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  redo(t, `# Spec\n\n## Repositories\n1. ${MAIN}: independent; all\n\n## Acceptance criteria\n- AC-1: x\n`);
  ok(t.job(ID, 'to', 'build'));
  assert.equal('repos' in t.json(), false);
  assert.equal(existsSync(t.wt('api')), false);
  assert.equal(existsSync(t.wt('docs')), false);
});

test('finishing the job removes the worktrees of the related repositories and leaves the branches and the checkouts', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  t.patch((j) => { j.pr = 5; });
  ok(t.jobWith({ FAKE_PR_STATE: 'CLOSED' }, ID, 'to', 'rejected'));
  assert.equal(t.json().stage, 'rejected');
  for (const name of ['api', 'docs']) {
    assert.equal(existsSync(t.wt(name)), false);
    assert.equal(existsSync(t.checkout(name)), true);
    assert.match(git(t.checkout(name), 'branch', '--list', `factory/${ID}`), /factory\//);
  }
  assert.equal(existsSync(t.worktree), false);
});

// --- lib/repos.js ---------------------------------------------------------------------------------------------------

const temp = () => mkdtempSync(join(tmpdir(), 'factory-repos-'));
// The fake ssh of the checkout serves its remote to this process (tests of a file run one after the other).
const own = (options) => { const c = relatedCheckout(options); Object.assign(process.env, c.env); return c; };

test('repoWorktree and nameSlug build <root>/.worktrees/repos/<name>/<id>', () => {
  assert.equal(nameSlug('Pagos API'), 'pagos-api');
  assert.equal(repoWorktree('/r', 'Pagos API', '001-x'), '/r/.worktrees/repos/pagos-api/001-x');
});

test('isUnderReposRoot is true only for two folders below .worktrees/repos', () => {
  const root = temp();
  mkdirSync(join(root, '.worktrees/repos/docs/001-x'), { recursive: true });
  assert.equal(isUnderReposRoot(root, join(root, '.worktrees/repos/docs/001-x')), true);
  for (const path of [root, join(root, '.worktrees'), join(root, '.worktrees/repos'), join(root, '.worktrees/repos/docs'), join(root, '.worktrees/repos/docs/001-x/deeper'), join(root, '.worktrees/hosted/docs/001-x'), join(temp(), 'x/y')]) {
    assert.equal(isUnderReposRoot(root, path), false, path);
  }
  assert.equal(isUnderReposRoot(undefined, join(root, '.worktrees/repos/docs/001-x')), false);
});

test('a symlink inside the repos folder that points elsewhere is not a repos worktree', () => {
  const root = temp();
  const victim = temp();
  mkdirSync(join(root, '.worktrees/repos/docs'), { recursive: true });
  symlinkSync(victim, join(root, '.worktrees/repos/docs/001-x'));
  assert.equal(isUnderReposRoot(root, join(root, '.worktrees/repos/docs/001-x')), false);
});

test('removeRepoWorktree refuses a path outside the root with a warning and deletes nothing', () => {
  const root = temp();
  const victim = temp();
  writeFileSync(join(victim, 'precious.txt'), 'keep\n');
  const warnings = [];
  removeRepoWorktree({ worktree: victim, checkout: join(temp(), 'gone') }, (w) => warnings.push(w), root);
  assert.ok(existsSync(join(victim, 'precious.txt')));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /not a worktree of a related repository of this checkout/);
  removeRepoWorktree({ worktree: victim }, (w) => warnings.push(w));
  assert.ok(existsSync(join(victim, 'precious.txt')));
});

test('removeRepoWorktree removes a real worktree through git, and a genuine one whose checkout is gone by hand', () => {
  const c = own({ name: 'docs' });
  const root = temp();
  const worktree = repoWorktree(root, 'docs', '001-x');
  const made = createRepoWorktree({ checkout: c.path, worktree, id: '001-x', repo: c.slug, branch: 'main' });
  assert.equal(made.base, 'origin/main');
  removeRepoWorktree({ worktree, checkout: c.path }, () => {}, root);
  assert.equal(existsSync(worktree), false);
  const lonely = repoWorktree(root, 'docs', '002-y');
  mkdirSync(lonely, { recursive: true });
  const warnings = [];
  removeRepoWorktree({ worktree: lonely, checkout: join(temp(), 'gone') }, (w) => warnings.push(w), root);
  assert.equal(existsSync(lonely), false);
  assert.match(warnings[0], /checkout/);
});

test('createRepoWorktree reuses an existing local branch and leaves an existing folder alone', () => {
  const c = own({ name: 'docs' });
  const root = temp();
  git(c.path, 'branch', 'factory/001-x', 'origin/main');
  const worktree = repoWorktree(root, 'docs', '001-x');
  createRepoWorktree({ checkout: c.path, worktree, id: '001-x', repo: c.slug, branch: 'main' });
  assert.equal(git(worktree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'factory/001-x');
  const again = createRepoWorktree({ checkout: c.path, worktree, id: '001-x', repo: c.slug, branch: 'main' });
  assert.equal(again.base_branch, 'main');
});

test('createRepoWorktree refuses an existing folder that is not a worktree of the checkout', () => {
  const c = own({ name: 'docs' });
  const other = own({ name: 'docs' });
  const root = temp();
  const plain = repoWorktree(root, 'docs', '001-x');
  mkdirSync(plain, { recursive: true });
  assert.throws(() => createRepoWorktree({ checkout: c.path, worktree: plain, id: '001-x', repo: c.slug, branch: 'main' }), /not a worktree of .*nothing was created/);
  const foreign = repoWorktree(root, 'docs', '002-y');
  createRepoWorktree({ checkout: other.path, worktree: foreign, id: '002-y', repo: other.slug, branch: 'main' });
  assert.throws(() => createRepoWorktree({ checkout: c.path, worktree: foreign, id: '002-y', repo: c.slug, branch: 'main' }), /not a worktree of/);
});

test('defaultBranch reads <remote>/HEAD, else asks the remote, else is null', () => {
  const set = own({ name: 'docs', base: 'trunk' });
  assert.equal(defaultBranch(set.path, 'origin'), 'trunk');
  const unset = own({ name: 'docs', base: 'trunk', setHead: false });
  git(unset.path, 'remote', 'set-head', 'origin', '-d');
  assert.equal(defaultBranch(unset.path, 'nowhere'), null);
});

test('branchOnRemote says pushed, not pushed or what went wrong', () => {
  const c = own({ name: 'docs' });
  assert.deepEqual(branchOnRemote(c.path, 'origin', 'main'), { pushed: true });
  assert.deepEqual(branchOnRemote(c.path, 'origin', 'factory/none'), { pushed: false });
  assert.ok(branchOnRemote(c.path, 'nowhere', 'main').error);
});

test('remoteFor finds the remote that points at the slug, whatever it is called, in any case', () => {
  const c = own({ name: 'docs', remote: 'upstream' });
  assert.equal(remoteFor(c.path, 'acme/docs'), 'upstream');
  assert.equal(remoteFor(c.path, 'ACME/Docs'), 'upstream');
  assert.equal(remoteFor(c.path, 'acme/other'), null);
  assert.equal(remoteFor(join(temp(), 'gone'), 'acme/docs'), null);
});
