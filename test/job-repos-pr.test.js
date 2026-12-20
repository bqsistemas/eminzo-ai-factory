// build > gate of a multi-repository job: the engine opens (or finds) one draft PR per other repository, as that repository's
// account, says "Refs" instead of "Closes" in the main PR and links every PR in one section. Real git, fake gh: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, git, ok, refused, setup } from './helpers/repos-job.js';
import { issue, pr } from './helpers/fake-gh-repos.js';
import { enterStage } from './helpers/stage-entry.js';

const MAIN_SLUG = `acme/${MAIN}`;
const BRANCH = `factory/${ID}`;

/** A job at build with every worktree committed and the branches pushed (unless `push: false`). The engine opens the main PR; `mainPr: true` has it open already. */
function atBuild({ lang = 'en', push = true, mainPr = false, repos = {}, state = {}, files = { api: {}, docs: {} } } = {}) {
  const t = setup({
    ghState: {
      tokens: { bob: 'tok-api', carol: 'tok-docs', alice: 'tok-main' },
      ...state,
      repos: {
        [MAIN_SLUG]: { labels: ['factory'], issues: [issue(312)], prs: mainPr ? [pr(10, { headRefName: BRANCH, baseRefName: 'main', body: 'Closes #312\n\nShows the detail.' })] : [] },
        'acme/api': { labels: [], issues: [], prs: [] },
        'acme/docs': { labels: [], issues: [], prs: [] },
        ...repos,
      },
    },
  });
  const cfg = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...cfg, language: lang }));
  ok(t.job(ID, 'to', 'build'));
  const local = JSON.parse(readFileSync(join(t.root, 'factory/config.local.json'), 'utf8'));
  local.related_checkouts['acme/api'].account = 'bob';
  local.related_checkouts['acme/docs'].account = 'carol';
  writeFileSync(join(t.root, 'factory/config.local.json'), JSON.stringify(local));
  for (const [name, extra] of [['api', files.api], ['docs', files.docs]]) {
    writeFileSync(join(t.wt(name), 'change.txt'), `${name}\n`);
    for (const [rel, text] of Object.entries(extra ?? {})) writeFileSync(join(t.wt(name), rel), text);
    git(t.wt(name), 'add', '-A');
    git(t.wt(name), 'commit', '-q', '-m', `${name} change`);
  }
  t.pushBranch = (name) => {
    const res = spawnSync('git', ['push', '-q', '-u', 'origin', BRANCH], { cwd: t.wt(name), env: t.env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  };
  writeFileSync(join(t.worktree, 'change.txt'), 'main\n');
  git(t.worktree, 'add', '-A');
  git(t.worktree, 'commit', '-q', '-m', 'main change');
  t.pushMain = () => {
    const res = spawnSync('git', ['push', '-q', '-u', 'origin', BRANCH], { cwd: t.worktree, env: t.env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  };
  if (push) { t.pushBranch('api'); t.pushBranch('docs'); t.pushMain(); }
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.prs = (slug) => t.fake.state().repos[slug]?.prs ?? [];
  t.calls = (verb) => t.fake.calls().filter((c) => c.args[0] === 'pr' && (!verb || c.args[1] === verb));
  return t;
}

test('opens a draft PR in each other repository, as its account, against its base, and records the numbers', () => {
  const t = atBuild();
  assert.equal(ok(t.job(ID, 'to', 'gate')), `${ID} gate`);
  const api = t.prs('acme/api');
  assert.equal(api.length, 1);
  assert.equal(api[0].isDraft, true);
  assert.equal(api[0].baseRefName, 'main');
  assert.equal(api[0].headRefName, BRANCH);
  assert.equal(api[0].title, 'payment history');
  assert.match(api[0].body, new RegExp(`^Refs ${MAIN_SLUG}#312$`, 'm'));
  assert.doesNotMatch(api[0].body, /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\s*:?\s+#\d+/i);
  const create = t.calls('create').find((c) => c.repo === 'acme/api');
  assert.equal(create.token, 'tok-api');
  assert.equal(t.calls('create').find((c) => c.repo === 'acme/docs').token, 'tok-docs');
  assert.equal(t.prs('acme/docs').length, 1);
  const job = t.json();
  assert.equal(job.pr, t.prs(MAIN_SLUG)[0].number);
  const by = Object.fromEntries(job.repos.map((r) => [r.name, r]));
  assert.equal(by.api.pr, api[0].number);
  assert.equal(by.docs.pr, t.prs('acme/docs')[0].number);
  assert.equal(job.stage, 'gate');
});

test('the engine opens the main PR as a draft against the base: Refs, never Closes, and the repos section', () => {
  const t = atBuild();
  ok(t.job(ID, 'to', 'gate'));
  const main = t.prs(MAIN_SLUG);
  assert.equal(main.length, 1);
  assert.equal(main[0].isDraft, true);
  assert.equal(main[0].baseRefName, 'main');
  assert.equal(main[0].headRefName, BRANCH);
  assert.match(main[0].body, /^Refs #312$/m);
  assert.doesNotMatch(main[0].body, /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\s*:?\s+#\d+/i);
  assert.equal(t.json().pr, main[0].number);
  assert.equal(t.calls('create').filter((c) => c.repo === MAIN_SLUG).length, 1);
});

test('the main PR says Refs instead of Closes and every PR carries the same linked section', () => {
  const t = atBuild({ mainPr: true });
  ok(t.job(ID, 'to', 'gate'));
  const mainBody = t.prs(MAIN_SLUG)[0].body;
  assert.match(mainBody, /^Refs #312$/m);
  assert.doesNotMatch(mainBody, /Closes #312/);
  for (const slug of ['acme/api', 'acme/docs', MAIN_SLUG]) assert.doesNotMatch(t.prs(slug)[0].body, /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\s+#\d+/i, `${slug}: no closing word`);
  assert.match(mainBody, /Shows the detail\./, 'the builder text stays');
  const [apiNo, docsNo] = [t.prs('acme/api')[0].number, t.prs('acme/docs')[0].number];
  for (const [slug, body] of [['acme/api', t.prs('acme/api')[0].body], ['acme/docs', t.prs('acme/docs')[0].body], [MAIN_SLUG, mainBody]]) {
    assert.match(body, new RegExp(`<!-- factory:repos-start ${ID} -->`), slug);
    assert.match(body, /One job, 3 repositories \(acme\/tienda-web#312\)\. Merge in this order:/, slug);
    assert.match(body, new RegExp(`1\\. acme/api#${apiNo}`), slug);
    assert.match(body, new RegExp(`2\\. acme/docs#${docsNo}`), slug);
    assert.match(body, /3\. acme\/tienda-web#10( ← this pull request)? \(the factory merges it last, then closes issue #312\)/, slug);
  }
  assert.match(t.prs('acme/api')[0].body, new RegExp(`1\\. acme/api#${apiNo} ← this pull request`));
  assert.doesNotMatch(t.prs('acme/api')[0].body, /acme\/docs#\d+ ← this/);
  assert.match(mainBody, /3\. acme\/tienda-web#10 ← this pull request \(the factory merges it last, then closes issue #312\)/);
});

test('the section follows the language of the factory', () => {
  const t = atBuild({ lang: 'es' });
  ok(t.job(ID, 'to', 'gate'));
  assert.match(t.prs('acme/api')[0].body, /Un job, 3 repositorios \(acme\/tienda-web#312\)\. Mergeá en este orden:/);
  assert.match(t.prs(MAIN_SLUG)[0].body, /la factory lo mergea al final y cierra el issue #312/);
});

test('with auto_merge off nothing says the factory merges', () => {
  const t = atBuild();
  const again = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...again, auto_merge: false }));
  enterStage(t.root, ID); // the config belongs to the state the build starts from: the main checkout must not change during build
  ok(t.job(ID, 'to', 'gate'));
  for (const slug of ['acme/api', MAIN_SLUG]) assert.doesNotMatch(t.prs(slug)[0].body, /the factory merges/);
});

test('a second run finds the PRs, opens nothing and edits nothing', () => {
  const t = atBuild();
  ok(t.job(ID, 'to', 'gate'));
  const before = JSON.stringify(t.fake.state().repos);
  t.patch((j) => { j.stage = 'build'; });
  t.fake.resetLog();
  ok(t.job(ID, 'to', 'gate'));
  assert.equal(t.calls('create').length, 0);
  assert.equal(t.calls('edit').length, 0);
  assert.equal(JSON.stringify(t.fake.state().repos), before);
});

test('reuses the open PR of the branch in a related repository', () => {
  const t = atBuild({ repos: { 'acme/api': { labels: [], issues: [], prs: [pr(76, { headRefName: BRANCH, baseRefName: 'main', body: 'mine' })] } } });
  ok(t.job(ID, 'to', 'gate'));
  assert.equal(t.json().repos.find((r) => r.name === 'api').pr, 76);
  assert.equal(t.prs('acme/api').length, 1);
  assert.equal(t.calls('create').filter((c) => c.repo === 'acme/api').length, 0);
  assert.match(t.prs('acme/api')[0].body, /^mine/);
  assert.match(t.prs('acme/api')[0].body, /1\. acme\/api#76 ← this pull request/);
});

test('lists with the head branch and the related owner, and ignores a PR from a fork', () => {
  const t = atBuild({ repos: { 'acme/api': { labels: [], issues: [], prs: [pr(4, { headRefName: BRANCH, isCrossRepository: true, headRepositoryOwner: { login: 'mallory' } })] } } });
  ok(t.job(ID, 'to', 'gate'));
  assert.notEqual(t.json().repos.find((r) => r.name === 'api').pr, 4);
  const list = t.calls('list').find((c) => c.repo === 'acme/api');
  assert.deepEqual(list.args.slice(list.args.indexOf('--head'), list.args.indexOf('--head') + 2), ['--head', BRANCH]);
  assert.equal(list.args[list.args.indexOf('--state') + 1], 'open');
});

test('refuses while a branch is not pushed, names the repository, opens nothing and writes nothing', () => {
  const t = atBuild({ push: false });
  t.pushBranch('api');
  t.pushMain();
  const before = t.raw();
  refused(t.job(ID, 'to', 'gate'), new RegExp(`${BRANCH} is not on the remote of docs; push it: git -C ${t.wt('docs')} push -u origin ${BRANCH}`));
  assert.equal(t.raw(), before);
  assert.equal(t.calls('create').length, 0);
});

test('refuses while the main branch is not pushed and opens nothing', () => {
  const t = atBuild({ push: false });
  t.pushBranch('api');
  t.pushBranch('docs');
  const before = t.raw();
  refused(t.job(ID, 'to', 'gate'), new RegExp(`${BRANCH} is not on the remote of ${MAIN}; push it: git -C ${t.worktree} push -u origin ${BRANCH}`));
  assert.equal(t.raw(), before);
  assert.equal(t.calls('create').length, 0);
});

test('a PR that cannot be opened is refused naming the repository; the retry finishes without a duplicate', () => {
  const t = atBuild({ state: { fail: { 'pr create --draft --base main --head': 'HTTP 403: forbidden', 'pr create': 'HTTP 403: forbidden' } } });
  const before = t.raw();
  refused(t.job(ID, 'to', 'gate'), /acme\/api.*403/s);
  assert.equal(t.raw(), before);
  t.fake.setState((s) => { s.fail = {}; });
  ok(t.job(ID, 'to', 'gate'));
  assert.equal(t.prs('acme/api').length, 1);
  assert.equal(t.prs('acme/docs').length, 1);
});

test('a repository without a detected test stack says so in its PR', () => {
  const t = atBuild({ files: { api: {}, docs: { 'notes.md': 'x\n' } } });
  ok(t.job(ID, 'to', 'gate'));
  assert.match(t.prs('acme/docs')[0].body, /^No automatic verification: this repository has no detected test stack\.$/m);
  assert.doesNotMatch(t.prs('acme/api')[0].body, /No automatic verification/, 'its factory checks it');
});

test('a timeout talking to a related repository refuses and writes nothing', () => {
  const t = atBuild({ state: { hang: true } });
  const before = t.raw();
  refused(spawnSync('sh', [join(process.cwd(), 'factory/bin/job'), ID, 'to', 'gate'], { encoding: 'utf8', cwd: t.root, env: { ...t.env, EMINZO_GH_TIMEOUT_MS: '600' } }), /timed out|acme\/api/);
  assert.equal(t.raw(), before);
});

test('a single-repository job opens nothing and keeps Closes', () => {
  const t = setup({ spec: '# Spec: Test\n\n## Goal\nx\n\n## Acceptance criteria\n- AC-1: y\n', ghState: { repos: { [MAIN_SLUG]: { labels: [], issues: [issue(312)], prs: [pr(10, { headRefName: BRANCH, baseRefName: 'main', body: 'Closes #312' })] } } } });
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().repos, undefined);
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  ok(t.job(ID, 'to', 'gate'));
  assert.equal(t.fake.calls().filter((c) => c.args[0] === 'pr' && (c.args[1] === 'create' || (c.args[1] === 'edit' && !c.args.includes('--add-label')))).length, 0);
  assert.equal(t.fake.state().repos[MAIN_SLUG].prs[0].body, 'Closes #312');
});
