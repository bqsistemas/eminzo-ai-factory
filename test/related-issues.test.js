// Related repositories phase 5: gh calls to another repository (timeout, account token) and `factory/bin/related issues`,
// the open delegated issues the spec writer may reuse. The gh used is a fake: no network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { crossGh, ghTimeoutMs } from '../factory/lib/cross-gh.js';
import { fakeGhRepos, issue } from './helpers/fake-gh-repos.js';

const bin = fileURLToPath(new URL('../factory/bin/related', import.meta.url));
const ORIGIN = '<!-- factory:origin acme/main#12 -->';

function setup({ repos, state = {}, local } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'related-issues-'));
  const root = join(dir, 'root');
  mkdirSync(join(root, 'factory'), { recursive: true });
  const related = Object.keys(repos ?? { 'acme/api': 1 }).map((repo) => ({ repo, description: `About ${repo}` }));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'acme/main', related_repos: related }));
  if (local) writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: local(dir) }));
  const fake = fakeGhRepos(join(dir, 'fake'), { main: 'acme/main', repos: repos ?? { 'acme/api': { labels: ['factory'], issues: [], prs: [] } }, ...state });
  const env = { ...process.env, FACTORY_ROOT: root, FACTORY_GH: fake.gh, EMINZO_GH_TIMEOUT_MS: '20000' };
  return { dir, root, fake, env, related: (timeout) => spawnSync(bin, ['issues'], { encoding: 'utf8', env: timeout ? { ...env, EMINZO_GH_TIMEOUT_MS: String(timeout) } : env }) };
}

describe('crossGh', () => {
  test('the timeout comes from EMINZO_GH_TIMEOUT_MS and defaults to 30 seconds', () => {
    assert.equal(ghTimeoutMs({}), 30_000);
    assert.equal(ghTimeoutMs({ EMINZO_GH_TIMEOUT_MS: '250' }), 250);
    assert.equal(ghTimeoutMs({ EMINZO_GH_TIMEOUT_MS: 'abc' }), 30_000);
  });

  test('a configured account becomes GH_TOKEN of the call only, and the token never reaches an error', () => {
    const t = setup({
      local: (dir) => ({ 'acme/api': { path: join(dir, 'api'), account: 'work-account' } }),
      state: { tokens: { 'work-account': 'ghp_SECRET123' }, fail: { 'issue view 9': 'bad credentials ghp_SECRET123' } },
    });
    const config = { related_checkouts: { 'Acme/API': { path: '/x', account: 'work-account' } } };
    const ctx = { gh: t.fake.gh, config, root: t.root };
    crossGh(ctx, 'acme/api', ['issue', 'list', '--repo', 'acme/api', '--json', 'number']);
    const call = t.fake.calls().find((c) => c.args[0] === 'issue');
    assert.equal(call.token, 'ghp_SECRET123');
    assert.equal(t.fake.calls().some((c) => c.args.join(' ').includes('ghp_SECRET123')), false, 'the token is never an argument');
    assert.throws(() => crossGh(ctx, 'acme/api', ['issue', 'view', '9', '--repo', 'acme/api']), (err) => {
      assert.ok(!err.message.includes('ghp_SECRET123'), err.message);
      assert.match(err.message, /bad credentials \*\*\*/);
      return true;
    });
  });

  test('a repository without an account uses the ambient login (no GH_TOKEN)', () => {
    const t = setup();
    crossGh({ gh: t.fake.gh, config: {}, root: t.root }, 'acme/api', ['issue', 'list', '--repo', 'acme/api']);
    assert.equal(t.fake.calls()[0].token, null);
  });

  test('an account whose token cannot be read refuses the call before any request', () => {
    const t = setup();
    const config = { related_checkouts: { 'acme/api': { path: '/x', account: 'ghost' } } };
    assert.throws(() => crossGh({ gh: t.fake.gh, config, root: t.root }, 'acme/api', ['issue', 'list']), /account ghost/);
    assert.equal(t.fake.calls().some((c) => c.args[0] === 'issue'), false);
  });

  test('a call that hangs is killed after the timeout', () => {
    const t = setup({ state: { hang: true } });
    process.env.EMINZO_GH_TIMEOUT_MS = '400';
    try {
      const started = Date.now();
      assert.throws(() => crossGh({ gh: t.fake.gh, config: {}, root: t.root }, 'acme/api', ['issue', 'list', '--repo', 'acme/api']), /timed out after 0s|timed out/);
      assert.ok(Date.now() - started < 10_000);
    } finally {
      delete process.env.EMINZO_GH_TIMEOUT_MS;
    }
  });
});

describe('factory/bin/related issues', () => {
  test('lists the open delegated issues of each related repository and ignores the rest', () => {
    const t = setup({
      repos: {
        'acme/api': { labels: ['factory'], prs: [], issues: [
          issue(3, { title: 'Add things (part of acme/main#12)', body: `x\n\n${ORIGIN}\n` }),
          issue(4, { title: 'Plain factory issue', body: 'no marker' }),
          issue(5, { title: 'Closed one', body: ORIGIN, state: 'CLOSED' }),
          issue(6, { title: 'Other author `rm -rf`\nsecond line', body: '<!-- factory:origin other/repo#2 -->', author: { login: 'bob' } }),
        ] },
        'acme/docs': { labels: ['factory'], issues: [], prs: [] },
      },
    });
    const res = t.related();
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.deepEqual(out.map((e) => e.name), ['api', 'docs']);
    assert.deepEqual(out[0].issues, [
      { number: 3, title: 'Add things (part of acme/main#12)', origin: 'acme/main#12' },
      { number: 6, title: 'Other author rm -rf second line', origin: 'other/repo#2' },
    ]);
    assert.deepEqual(out[1].issues, []);
    const list = t.fake.calls().find((c) => c.args[1] === 'list');
    assert.deepEqual(list.args.slice(0, 4), ['issue', 'list', '--repo', 'acme/api']);
  });

  test('gh unavailable is reported per repository and never fails the command', () => {
    const t = setup({ state: { unreachable: true } });
    const res = t.related();
    assert.equal(res.status, 0, res.stderr);
    const [entry] = JSON.parse(res.stdout);
    assert.equal(entry.issues, undefined);
    assert.match(entry.unavailable, /error connecting/);
  });

  test('a hung gh is reported as unavailable after the timeout', () => {
    const t = setup({ state: { hang: true } });
    const res = t.related(600);
    assert.equal(res.status, 0, res.stderr);
    assert.match(JSON.parse(res.stdout)[0].unavailable, /timed out/);
  });

  test('the configured account is used and its token is never printed', () => {
    const t = setup({ local: (dir) => ({ 'acme/api': { path: join(dir, 'api'), account: 'work' } }), state: { tokens: { work: 'ghp_TOPSECRET' } } });
    const res = t.related();
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!res.stdout.includes('ghp_TOPSECRET') && !res.stderr.includes('ghp_TOPSECRET'));
    assert.equal(t.fake.calls().find((c) => c.args[1] === 'list').token, 'ghp_TOPSECRET');
  });

  test('without arguments the command still lists the checkouts, and another argument is a usage error', () => {
    const t = setup();
    const plain = spawnSync(bin, [], { encoding: 'utf8', env: t.env });
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(JSON.parse(plain.stdout)[0].state, 'missing');
    assert.equal(t.fake.calls().length, 0, 'the plain listing never calls gh');
    assert.equal(spawnSync(bin, ['nope'], { encoding: 'utf8', env: t.env }).status, 2);
  });
});
