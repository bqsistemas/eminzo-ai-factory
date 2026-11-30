// gh calls aimed at another repository: made as the configured account, bounded in time, argv-only, and the token never shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { accountFor, crossGh, crossGhWithBody, ghTimeoutMs, repoArgs } from '../factory/lib/cross-gh.js';
import { applySection, refsForClosing } from '../factory/lib/job.js';
import { fakeGhRepos, pr } from './helpers/fake-gh-repos.js';

function fixture(state = {}) {
  const fake = fakeGhRepos(mkdtempSync(join(tmpdir(), 'cross-gh-')), { tokens: { bob: 'secret-token-bob' }, repos: { 'acme/api': { prs: [pr(1)] } }, ...state });
  const config = { related_checkouts: { 'Acme/API': { path: '/x', account: 'bob' } } };
  return { fake, ctx: { gh: fake.gh, config, root: tmpdir() } };
}

test('the account of a repository is found in any case; none means the ambient login', () => {
  const { ctx } = fixture();
  assert.equal(accountFor(ctx.config, 'acme/api'), 'bob');
  assert.equal(accountFor(ctx.config, 'acme/docs'), null);
});

test('a call is made with the account token and the repository, and nothing else carries the token', () => {
  const { fake, ctx } = fixture();
  crossGh(ctx, 'acme/api', ['pr', 'view', '1', '--json', 'state', ...repoArgs('acme/api')]);
  const call = fake.calls().find((c) => c.args[0] === 'pr');
  assert.equal(call.token, 'secret-token-bob');
  assert.ok(!JSON.stringify(call.args).includes('secret-token-bob'));
});

test('a failure names the command and never the token', () => {
  const { ctx } = fixture({ fail: { 'pr view': 'denied for secret-token-bob' } });
  assert.throws(() => crossGh(ctx, 'acme/api', ['pr', 'view', '1', ...repoArgs('acme/api')]), (err) => /gh pr view failed/.test(err.message) && !err.message.includes('secret-token-bob'));
});

test('a missing token is an error that says which account to log in', () => {
  const { ctx } = fixture({ tokens: {} });
  assert.throws(() => crossGh(ctx, 'acme/api', ['pr', 'list', ...repoArgs('acme/api')]), /could not read the gh token of the account bob for acme\/api/);
});

test('a call that hangs is cut at the bound', () => {
  const { ctx } = fixture({ hang: true });
  // The bound also covers the token lookup, a fake gh that starts a Node process: 1.5s leaves it room on a busy machine.
  process.env.EMINZO_GH_TIMEOUT_MS = '1500';
  try {
    assert.equal(ghTimeoutMs(), 1500);
    assert.throws(() => crossGh(ctx, 'acme/api', ['pr', 'list', ...repoArgs('acme/api')]), /gh pr list timed out after 2s/);
  } finally {
    delete process.env.EMINZO_GH_TIMEOUT_MS;
  }
  assert.equal(ghTimeoutMs(), 30000);
});

test('a body travels through --body-file, never an argument', () => {
  const { fake, ctx } = fixture();
  crossGhWithBody(ctx, 'acme/api', ['pr', 'edit', '1', ...repoArgs('acme/api')], 'hello `rm -rf`');
  const call = fake.calls().find((c) => c.args[1] === 'edit');
  assert.equal(call.body, 'hello `rm -rf`');
  assert.ok(!call.args.some((a) => a.includes('rm -rf')));
});

test('only an owner/name slug becomes a --repo flag', () => {
  assert.deepEqual(repoArgs('acme/api'), ['--repo', 'acme/api']);
  assert.throws(() => repoArgs('acme/api; rm'), /not an owner\/name/);
});

test('refsForClosing turns closing words of this issue into Refs and leaves other text alone', () => {
  assert.equal(refsForClosing('Closes #312\nfixes: #312 and Resolved acme/tienda-web#312', 312), 'Refs #312\nRefs #312 and Refs acme/tienda-web#312');
  assert.equal(refsForClosing('Closes https://github.com/acme/tienda-web/issues/312 and fixes: https://github.com/a/b/issues/3120', 312), 'Refs https://github.com/acme/tienda-web/issues/312 and fixes: https://github.com/a/b/issues/3120');
  assert.equal(refsForClosing('Closes #3120 and closes #31', 312), 'Closes #3120 and closes #31');
  assert.equal(refsForClosing('This closes the loop #312', 312), 'This closes the loop #312');
});

test('applySection appends once, replaces in place and refuses stray markers', () => {
  const m = { start: '<!-- s -->', end: '<!-- e -->' };
  const sec = (t) => `${m.start}${t}${m.end}`;
  assert.equal(applySection('Hi\n', sec('a'), m), `Hi\n\n${sec('a')}\n`);
  assert.equal(applySection(`Hi\n\n${sec('a')}\n`, sec('b'), m), `Hi\n\n${sec('b')}\n`);
  assert.equal(applySection(`${m.start} only`, sec('a'), m), null);
});
