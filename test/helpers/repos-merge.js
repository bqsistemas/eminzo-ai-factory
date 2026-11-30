// A multi-repository job brought, with the real engine, up to the approve stage: three repositories (api and docs related, tienda-web
// main), every branch pushed, one PR each, the gate run and passed, the code review passed, and an APPROVE decision written.
// From there the tests drive `to merging`, `merges` and the human paths. gh is the stateful fake of fake-gh-repos.js.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, SPEC, git, ok, repo, setup } from './repos-job.js';
import { issue, pr } from './fake-gh-repos.js';

export const MAIN_SLUG = `acme/${MAIN}`;
export const BRANCH = `factory/${ID}`;
const PASS = '#!/bin/sh\nexit 0\n';

/** The main repository in the MIDDLE of the plan: api, then tienda-web, then docs. */
export const SPEC_MAIN_MIDDLE = [
  '# Spec: payment history', '', '## Goal', 'Show the detail.', '',
  '## Repositories',
  '1. api: provides; add the detail endpoint',
  `2. ${MAIN}: consumes; show the detail`,
  '3. docs: consumes; document it',
  '', '## Contract', 'additive only.', '',
  '## Acceptance criteria',
  '### api', '- AC-1: the endpoint answers.',
  `### ${MAIN}`, '- AC-2: it shows it.',
  '### docs', '- AC-3: the page exists.', '',
].join('\n');

/** The main repository first, as a provider: tienda-web provides, api and docs consume. */
export const SPEC_MAIN_FIRST = [
  '# Spec: payment history', '', '## Goal', 'Show the detail.', '',
  '## Repositories',
  `1. ${MAIN}: provides; add the detail endpoint`,
  '2. api: consumes; call it',
  '3. docs: consumes; document it',
  '', '## Contract', 'additive only.', '',
  '## Acceptance criteria',
  `### ${MAIN}`, '- AC-1: the endpoint answers.',
  '### api', '- AC-2: it calls it.',
  '### docs', '- AC-3: the page exists.', '',
].join('\n');

/**
 * @param {{ spec?: string, autoMerge?: boolean, lang?: string, state?: object }} options
 * @returns the harness of setup() plus `prs(slug)`, `calls(verb)`, `read(rel)`, `setPr(slug, number, fn)` and `base(name, file, text)` (a commit
 *   on the remote base of a repository, so the sync at merge brings something).
 */
export function atApprove({ spec = SPEC, autoMerge, lang = 'en', state = {} } = {}) {
  const t = setup({
    spec,
    ghState: {
      tokens: { alice: 'tok-main' },
      ...state,
      repos: {
        [MAIN_SLUG]: { labels: ['factory', 'factory:needs-human'], issues: [issue(312)], prs: [] },
        'acme/api': { labels: [], issues: [], prs: [] },
        'acme/docs': { labels: [], issues: [], prs: [] },
        ...state.repos,
      },
    },
  });
  const cfg = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...cfg, language: lang, ...(autoMerge === undefined ? {} : { auto_merge: autoMerge }) }));
  writeFileSync(join(t.root, 'factory/checks.sh'), PASS);
  ok(t.job(ID, 'to', 'build'));
  mkdirSync(join(t.checkout('api'), 'factory'), { recursive: true });
  writeFileSync(join(t.checkout('api'), 'factory/checks.sh'), PASS);
  const trees = { api: t.wt('api'), docs: t.wt('docs'), [MAIN]: t.worktree };
  for (const [name, dir] of Object.entries(trees)) {
    writeFileSync(join(dir, 'change.txt'), `${name}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `${name} change`);
  }
  for (const name of ['api', 'docs', MAIN]) {
    const res = spawnSync('git', ['push', '-q', '-u', 'origin', BRANCH], { cwd: trees[name], env: t.env, encoding: 'utf8' });
    if (res.status !== 0) throw new Error(res.stderr);
  }
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  ok(t.job(ID, 'to', 'gate'));
  const gate = spawnSync('sh', [join(repo, 'factory/bin/gate'), ID], { cwd: t.root, env: t.env, encoding: 'utf8' });
  if (gate.status !== 0) throw new Error(`gate failed:\n${gate.stdout}\n${gate.stderr}`);
  ok(t.job(ID, 'to', 'review'));
  for (const lens of Object.keys(t.json().reviews)) writeFileSync(join(t.jobDir, `round-1/review-${lens}.md`), 'VERDICT: PASS\n');
  ok(t.job(ID, 'to', 'approve'));
  writeFileSync(join(t.jobDir, 'decision.md'), 'APPROVE\n\nAll repositories read.\n');
  t.patch((j) => { j.approve_entered = new Date(Date.now() - 60000).toISOString(); });
  t.trees = trees;
  t.prs = (slug) => t.fake.state().repos[slug]?.prs ?? [];
  t.calls = (verb) => t.fake.calls().filter((c) => c.args[0] === 'pr' && (!verb || c.args[1] === verb));
  t.read = (rel) => readFileSync(join(t.jobDir, rel), 'utf8');
  t.setPr = (slug, number, fn) => t.fake.setState((s) => { fn(s.repos[slug].prs.find((p) => p.number === number)); });
  t.prNumber = (name) => (name === MAIN ? t.json().pr : t.json().repos.find((r) => r.name === name).pr);
  t.slug = (name) => (name === MAIN ? MAIN_SLUG : `acme/${name}`);
  t.setState = (name, state) => t.setPr(t.slug(name), t.prNumber(name), (p) => { p.state = state; if (state === 'MERGED') p.mergedAt = new Date().toISOString(); });
  t.base = (name, file, text) => {
    const other = join(t.dir, `base-${name}-${Math.random().toString(36).slice(2)}`);
    const bare = name === MAIN ? t.origin : join(t.shared, `origins/acme/${name}.git`);
    git(t.dir, 'clone', '-q', bare, other);
    writeFileSync(join(other, file), text);
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', `base ${name}`);
    git(other, 'push', '-q', 'origin', 'main');
  };
  return t;
}
