// PR 2.1: the organization source: config validation, clone URL, cache folder and resolving a pinned ref.
import assert from 'node:assert/strict';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { orgCacheDir, orgCloneUrl, orgGuidanceProblems, resolveOrg } from '../factory/lib/org-guidance.js';
import { orgSource } from './helpers/org-source.js';

const SHA = 'a'.repeat(40);
const ok = { repo: 'acme/eng-standards', ref: 'v1', paths: ['standards/'] };

test('config: a missing key is fine, a valid one has no problems', () => {
  assert.deepEqual(orgGuidanceProblems({}), []);
  assert.deepEqual(orgGuidanceProblems({ org_guidance: ok }), []);
  assert.deepEqual(orgGuidanceProblems({ org_guidance: { ...ok, ref: SHA } }), []);
});

test('config: every bad shape says what is wrong', () => {
  const bad = (org_guidance) => orgGuidanceProblems({ org_guidance }).join('; ');
  assert.match(bad('acme/x'), /object/);
  assert.match(bad({ ...ok, repo: '' }), /repo/);
  assert.match(bad({ ...ok, ref: undefined }), /ref/);
  assert.match(bad({ ...ok, paths: [] }), /paths/);
  assert.match(bad({ ...ok, paths: ['/etc'] }), /paths/);
  assert.match(bad({ ...ok, paths: ['../x'] }), /paths/);
  assert.match(bad({ ...ok, paths: [''] }), /paths/);
  assert.match(bad({ ...ok, ref: '--upload-pack=x' }), /ref/);
  assert.match(bad({ ...ok, repo: '-oProxy' }), /repo/);
});

test('clone url: owner/name goes to GitHub, a URL or a path stays as written', () => {
  assert.equal(orgCloneUrl('acme/eng-standards'), 'https://github.com/acme/eng-standards.git');
  assert.equal(orgCloneUrl('git@github.com:acme/x.git'), 'git@github.com:acme/x.git');
  assert.equal(orgCloneUrl('file:///srv/x.git'), 'file:///srv/x.git');
  assert.equal(orgCloneUrl('/srv/x.git'), '/srv/x.git');
});

test('cache folder: <home>/.eminzo/org/<owner>__<name>', () => {
  assert.match(orgCacheDir('/h', 'acme/eng-standards'), /^\/h\/\.eminzo\/org\/acme__eng-standards-[0-9a-f]{8}$/);
  assert.match(orgCacheDir('/h', 'https://github.com/Acme/Eng.git'), /^\/h\/\.eminzo\/org\/Acme__Eng-[0-9a-f]{8}$/);
  assert.match(orgCacheDir('/h', '/tmp/x/eng-standards.git'), /^\/h\/\.eminzo\/org\/[\w.-]+__eng-standards-[0-9a-f]{8}$/);
  assert.notEqual(orgCacheDir('/h', 'https://github.com/acme/x.git'), orgCacheDir('/h', 'https://ghe.example.com/acme/x.git'), 'one folder per URL');
});

test('resolve: a tag resolves to its commit and fills the cache', () => {
  const s = orgSource();
  const r = resolveOrg({ org: { ...ok, repo: s.bare }, home: s.home });
  assert.equal(r.ok, true);
  assert.equal(r.sha, s.sha);
  assert.ok(existsSync(join(r.dir, 'HEAD')));
  assert.ok(r.dir.startsWith(join(s.home, '.eminzo', 'org')));
});

test('resolve: a 40-char SHA works, and a ref already in the cache needs no remote', () => {
  const s = orgSource();
  const a = resolveOrg({ org: { ...ok, repo: s.bare, ref: s.sha }, home: s.home });
  assert.equal(a.sha, s.sha);
  renameSync(s.bare, `${s.bare}.moved`);
  const b = resolveOrg({ org: { ...ok, repo: s.bare, ref: s.sha }, home: s.home });
  assert.equal(b.ok, true, 'cached: the remote is not asked');
  assert.equal(b.sha, s.sha);
});

test('resolve: a branch name is refused with a clear message', () => {
  const s = orgSource();
  const r = resolveOrg({ org: { ...ok, repo: s.bare, ref: 'main' }, home: s.home });
  assert.equal(r.ok, false);
  assert.match(r.reason, /main is a branch/);
  assert.match(r.reason, /tag or a 40-character commit/);
});

test('resolve: an unknown ref and an unreachable repository fail without throwing', () => {
  const s = orgSource();
  const none = resolveOrg({ org: { ...ok, repo: s.bare, ref: 'v9' }, home: s.home });
  assert.equal(none.ok, false);
  assert.match(none.reason, /v9/);
  const gone = resolveOrg({ org: { ...ok, repo: join(s.home, 'nope.git') }, home: s.home });
  assert.equal(gone.ok, false);
  assert.ok(gone.reason.length > 0);
});

test('resolve: a moved branch never changes a pinned tag; a new tag is fetched when missing', () => {
  const s = orgSource();
  assert.equal(resolveOrg({ org: { ...ok, repo: s.bare }, home: s.home }).sha, s.sha);
  const next = s.commit({ 'standards/new.md': '# New\n' }, 'v2');
  assert.equal(resolveOrg({ org: { ...ok, repo: s.bare }, home: s.home }).sha, s.sha);
  assert.equal(resolveOrg({ org: { ...ok, repo: s.bare, ref: 'v2' }, home: s.home }).sha, next);
});
