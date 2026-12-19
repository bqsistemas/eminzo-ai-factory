// Job 066: `factory/bin/related` reports, read-only, how each related repository is checked out on this machine.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENGINE_COMMANDS } from '../cli/src/engine.js';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const bin = fileURLToPath(new URL('../factory/bin/related', import.meta.url));
const cli = fileURLToPath(new URL('../cli/bin/eminzo.js', import.meta.url));
const entry = (repo, description = `About ${repo}`) => ({ repo, description });

const sh = (cwd, ...args) => {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
};
const gitRepo = (origin) => {
  const dir = tempDir('related-co-');
  sh(dir, 'init', '-q');
  if (origin) sh(dir, 'remote', 'add', 'origin', origin);
  return dir;
};
function mainRepo(related, local) {
  const root = tempDir('related-main-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ engine: '0.2.x', repo: 'acme/main', ...(related === undefined ? {} : { related_repos: related }) }));
  if (local !== undefined) writeFileSync(join(root, 'factory/config.local.json'), typeof local === 'string' ? local : JSON.stringify(local));
  return root;
}
const related = (root, args = []) => spawnSync(bin, args, { encoding: 'utf8', env: { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root } });

describe('factory/bin/related', () => {
  test('AC-1: one entry per related repository with its state, and never a remote URL', () => {
    const ok = gitRepo('https://github.com/ACME/Payments-API.git');
    const notRepo = tempDir('related-plain-');
    const other = gitRepo('https://x-access-token:s3cret@github.com/other/thing.git');
    const noOrigin = gitRepo();
    const repos = ['acme/payments-api', 'acme/none', 'acme/gone', 'acme/plain', 'acme/other', 'acme/noorigin'];
    const root = mainRepo(repos.map((r) => entry(r)), {
      related_checkouts: {
        'ACME/Payments-Api': { path: ok },
        'acme/GONE': { path: join(tmpdir(), 'does-not-exist-066') },
        'Acme/Plain': { path: notRepo },
        'acme/Other': { path: other },
        'acme/NoOrigin': { path: noOrigin },
      },
    });
    const res = related(root);
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.ok(res.stdout.endsWith('\n'));
    assert.deepEqual(out.map((e) => e.repo), repos);
    for (const e of out) assert.deepEqual(Object.keys(e).sort(), e.state === 'ok' ? ['description', 'factory', 'name', 'path', 'repo', 'state'] : ['description', 'name', 'path', 'repo', 'state']);
    assert.deepEqual(out.map((e) => e.state), ['ok', 'missing', 'missing', 'missing', 'mismatch', 'mismatch']);
    assert.deepEqual(out.map((e) => e.path), [ok, null, null, null, null, null]);
    assert.ok(!/https?:|s3cret|github\.com/.test(res.stdout), res.stdout);
  });

  test('an ok entry reports whether its checkout has a factory; other states have no factory field', () => {
    const mk = (files) => {
      const dir = gitRepo('git@github.com:acme/x.git');
      for (const f of files) {
        mkdirSync(join(dir, f, '..'), { recursive: true });
        writeFileSync(join(dir, f), '{}');
      }
      return dir;
    };
    const cases = {
      'acme/none': mk([]),
      'acme/config': mk(['factory/config.json']),
      'acme/manifest': mk(['factory/.manifest.json']),
      'acme/installing': mk(['factory/config.json', 'factory/.installing']),
      'acme/installing-manifest': mk(['factory/.manifest.json', 'factory/.installing']),
    };
    const checkouts = Object.fromEntries(Object.entries(cases).map(([slug, path]) => [slug, { path }]));
    for (const slug of Object.keys(cases)) sh(cases[slug], 'remote', 'set-url', 'origin', `https://github.com/${slug}.git`);
    checkouts['acme/other'] = { path: gitRepo('https://github.com/x/y.git') };
    const root = mainRepo([...Object.keys(cases), 'acme/other', 'acme/gone'].map((r) => entry(r)), { related_checkouts: checkouts });
    const out = JSON.parse(related(root).stdout);
    assert.deepEqual(out.map((e) => e.factory), ['not-installed', 'installed', 'installed', 'not-installed', 'not-installed', undefined, undefined]);
    assert.deepEqual(out.map((e) => e.state), ['ok', 'ok', 'ok', 'ok', 'ok', 'mismatch', 'missing']);
    assert.ok(!('factory' in out[5]) && !('factory' in out[6]));
  });

  test('AC-3: names are short unless they repeat; no list prints []; an invalid local config is refused', () => {
    const root = mainRepo([entry('acme/api'), entry('other/API'), entry('acme/web'), entry('ACME/Web')]);
    const res = related(root);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).map((e) => e.name), ['acme/api', 'other/API', 'web']);
    for (const none of [undefined, []]) {
      const r = related(mainRepo(none));
      assert.equal(r.status, 0);
      assert.deepEqual(JSON.parse(r.stdout), []);
    }
    const refused = related(mainRepo([entry('acme/api')], '{ nope'));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^refused: config\.local\.json: /);
    assert.equal(related(root, ['x']).status, 2);
  });

  test('AC-3: related is an engine command and appears in eminzo help', () => {
    assert.ok(ENGINE_COMMANDS.includes('related'));
    const help = spawnSync('node', [cli, 'help'], { encoding: 'utf8' });
    assert.match(help.stdout, /\brelated\b/);
  });
});

describe('git calls are bounded', () => {
  test('a git that hangs makes the checkout missing after the timeout instead of blocking', async () => {
    const { chmodSync } = await import('node:fs');
    const { checkoutState } = await import('../factory/lib/related.js');
    const dir = tempDir('related-hang-');
    writeFileSync(join(dir, 'git'), '#!/bin/sh\nexec sleep 5\n');
    chmodSync(join(dir, 'git'), 0o755);
    const checkout = tempDir('related-hang-co-');
    const saved = { PATH: process.env.PATH, ms: process.env.EMINZO_GIT_TIMEOUT_MS };
    process.env.PATH = `${dir}:${saved.PATH}`;
    process.env.EMINZO_GIT_TIMEOUT_MS = '200';
    const started = Date.now();
    try {
      assert.deepEqual(checkoutState('acme/api', { 'acme/api': { path: checkout } }), { state: 'missing', path: null });
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.ms === undefined) delete process.env.EMINZO_GIT_TIMEOUT_MS; else process.env.EMINZO_GIT_TIMEOUT_MS = saved.ms;
    }
    assert.ok(Date.now() - started < 3000, 'returned well before the 5 s sleep');
  });
});
