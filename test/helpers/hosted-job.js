// A hosted job sitting at a stage of the build loop, for the tests of phase 6 part B: the origin job approved and delegated in the
// harness (acme/shop, issue #7), `acme/docs` a real checkout with a bare origin, a fake gh that knows both repositories.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, PLAN_HOSTED, SPEC, ok, setup } from './delegation-harness.js';
import { git, relatedCheckout } from './hosted-checkout.js';

export const HID = '007-hosted-docs';
export const SPEC_HOSTED = '# Spec: docs\n\n## Goal\nDocument it.\n\n## Acceptance criteria\n- AC-1: documented.\n';

/**
 * @param {{ files?: object, stage?: string, round?: number, team?: object, state?: object, repos?: object, accounts?: boolean }} options
 *   `accounts` configures a gh account for acme/docs (its token shows in the fake's log)
 */
export function hostedAt({ files, stage = 'build', round = 1, team = {}, state = {}, repos = {}, accounts = false, plan = PLAN_HOSTED } = {}) {
  const docs = relatedCheckout({ files });
  const t = setup({
    spec: SPEC + plan, approve: true, team, repos, env: docs.env,
    local: () => ({ related_checkouts: { 'acme/docs': { ...docs.local, ...(accounts ? { account: 'docs-bot' } : {}) } } }),
    state: { ...(accounts ? { tokens: { 'docs-bot': 'tok-docs' } } : {}), ...state },
  });
  ok(t.job(ID, 'delegate'));
  const hdir = join(t.root, 'factory/jobs', HID);
  const wt = join(t.root, '.worktrees', 'hosted', 'docs', HID);
  const hjob = () => JSON.parse(readFileSync(join(hdir, 'job.json'), 'utf8'));
  const h = {
    t, docs, hdir, wt, hjob, id: HID,
    patch(fn) { const j = hjob(); fn(j); writeFileSync(join(hdir, 'job.json'), JSON.stringify(j, null, 2)); },
    write(rel, text) { mkdirSync(join(hdir, rel, '..'), { recursive: true }); writeFileSync(join(hdir, rel), text); },
    read: (rel) => readFileSync(join(hdir, rel), 'utf8'),
    job: (...args) => t.job(HID, ...args),
    commit(fileMap = { 'index.js': 'x\n' }, message = 'work') {
      for (const [rel, text] of Object.entries(fileMap)) { mkdirSync(join(wt, rel, '..'), { recursive: true }); writeFileSync(join(wt, rel), text); }
      git(wt, 'add', '-A');
      git(wt, 'commit', '-q', '-m', message);
    },
    /** `git push` as the builder would: through the fake ssh, so the bare origin gets the branch. */
    push() {
      const res = spawnSync('git', ['-C', wt, 'push', '-q', 'origin', `factory/${HID}`], { encoding: 'utf8', env: t.env });
      if (res.status !== 0) throw new Error(`push failed: ${res.stderr}`);
    },
    prs: () => t.fake.state().repos['acme/docs'].prs,
    /** The gh calls about pull requests, from the log. */
    prCalls: () => t.fake.calls().filter((c) => c.args[0] === 'pr'),
  };
  h.write('spec.md', SPEC_HOSTED);
  h.patch((j) => { j.stage = stage; j.round = round; });
  if (stage !== 'spec') h.write('build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  return h;
}

export { ID, ok, SPEC };
