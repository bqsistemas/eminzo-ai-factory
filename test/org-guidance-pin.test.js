// PR 2.1: the organization source in the guidance map: copied from the pinned ref, listed first, kept once per job.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pinJob, renderGuidance } from '../factory/lib/guidance.js';
import { orgSource } from './helpers/org-source.js';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A job folder and a main repository (clone + bare origin) with a CLAUDE.md. */
function job() {
  const dir = mkdtempSync(join(tmpdir(), 'org-pin-'));
  const origin = join(dir, 'tienda-web.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const clone = join(dir, 'clone');
  mkdirSync(clone);
  git(clone, 'init', '-q', '-b', 'main');
  writeFileSync(join(clone, 'CLAUDE.md'), '# Rules\n');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'init');
  git(clone, 'remote', 'add', 'origin', origin);
  git(clone, 'push', '-q', 'origin', 'main');
  const jobDir = join(dir, 'job');
  mkdirSync(jobDir);
  return { jobDir, main: { name: 'tienda-web', checkout: clone, remote: 'origin', branch: 'main' } };
}
const mapOf = (j) => readFileSync(join(j.jobDir, 'guidance.md'), 'utf8');
const orgOf = (s, extra = {}) => ({ repo: s.bare, ref: 'v1', paths: ['standards/'], ...extra });
const pin = (j, s, org, previous = null) => pinJob({ dir: j.jobDir, jobId: '041-cart', repos: [j.main], previous, org, home: s.home });

test('the paths are copied from the ref and listed before the repository', () => {
  const s = orgSource();
  const j = job();
  const g = pin(j, s, orgOf(s));
  assert.deepEqual(g.org, { repo: s.bare, ref: 'v1', sha: s.sha });
  assert.equal(readFileSync(join(j.jobDir, 'guidance/org/standards/security.md'), 'utf8'), '# Security\nNever log tokens.\n');
  assert.ok(existsSync(join(j.jobDir, 'guidance/org/standards/api/rest.md')));
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org/other/skip.md')), 'only the listed paths');
  const map = mapOf(j);
  assert.match(map, new RegExp(`^## Organization: ${s.bare.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} @ v1\\n`, 'm'));
  assert.match(map, /- standards\/security\.md -> guidance\/org\/standards\/security\.md/);
  assert.match(map, /- standards\/api\/rest\.md -> guidance\/org\/standards\/api\/rest\.md/);
  assert.ok(map.indexOf('## Organization:') < map.indexOf('## tienda-web') || !map.includes('## tienda-web'), 'organization first');
  assert.ok(map.indexOf('## Organization:') < map.indexOf('Root instructions'));
  assert.doesNotMatch(map, /20\d\d-\d\d-\d\dT/, 'no time in the map');
});

test('a path can name one file, and only tracked files are copied', () => {
  const s = orgSource();
  writeFileSync(join(s.work, 'standards/untracked.md'), 'x');
  const j = job();
  pin(j, s, orgOf(s, { paths: ['standards/security.md'] }));
  assert.ok(existsSync(join(j.jobDir, 'guidance/org/standards/security.md')));
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org/standards/api/rest.md')));
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org/standards/untracked.md')));
});

test('symlinks follow the repository rules: inside is copied as the file, outside is skipped and listed', () => {
  const s = orgSource();
  s.commit({ 'standards/alias.md': { link: 'security.md' }, 'standards/evil.md': { link: '/etc/passwd' }, 'standards/up.md': { link: '../other/skip.md' } }, 'v2');
  const j = job();
  const g = pin(j, s, orgOf(s, { ref: 'v2' }));
  assert.equal(readFileSync(join(j.jobDir, 'guidance/org/standards/alias.md'), 'utf8'), '# Security\nNever log tokens.\n');
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org/standards/evil.md')));
  assert.equal(g.org.skipped.length, 1);
  assert.match(mapOf(j), /Skipped: standards\/evil\.md \(outside the repo\)/);
});

test('a ref the clone cannot give leaves the job going, with the reason in the map and in job.json', () => {
  const s = orgSource();
  const j = job();
  const g = pin(j, s, orgOf(s, { repo: join(s.home, 'nope.git') }));
  assert.equal(g.org.missing, true);
  assert.ok(g.org.reason);
  assert.equal(g.org.sha, undefined);
  assert.ok(g.sha, 'the repository itself is pinned');
  assert.match(mapOf(j), /## Organization: .*nope\.git @ v1\nNot pinned: could not read /);
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org')));
});

test('a branch ref is missing with the branch message', () => {
  const s = orgSource();
  const j = job();
  const g = pin(j, s, orgOf(s, { ref: 'main' }));
  assert.equal(g.org.missing, true);
  assert.match(g.org.reason, /is a branch/);
  assert.match(mapOf(j), /Not pinned: .*is a branch/);
});

test('an invalid org_guidance is missing with the validation message, and nothing is fetched', () => {
  const s = orgSource();
  const j = job();
  const g = pin(j, s, { repo: s.bare, ref: 'v1', paths: [] });
  assert.equal(g.org.missing, true);
  assert.match(g.org.reason, /paths/);
});

test('pinned once per job: a later pin keeps the commit and the copies even when the ref moves or the source is gone', () => {
  const s = orgSource();
  const j = job();
  const first = pin(j, s, orgOf(s));
  const before = mapOf(j);
  renameSync(s.bare, `${s.bare}.moved`);
  const again = pinJob({ dir: j.jobDir, jobId: '041-cart', repos: [j.main, { name: 'pagos-api', checkout: null, reason: 'x' }], previous: first, org: orgOf(s), home: s.home });
  assert.deepEqual(again.org, first.org);
  assert.match(mapOf(j), /- standards\/security\.md -> guidance\/org\/standards\/security\.md/);
  assert.match(before, /Organization/);
});

test('a missing source stays missing for the job, even when it can be read later', () => {
  const s = orgSource();
  const j = job();
  renameSync(s.bare, `${s.bare}.moved`);
  const first = pin(j, s, orgOf(s));
  assert.equal(first.org.missing, true);
  renameSync(`${s.bare}.moved`, s.bare);
  const second = pinJob({ dir: j.jobDir, jobId: '041-cart', repos: [j.main, { name: 'pagos-api', checkout: null, reason: 'x' }], previous: first, org: orgOf(s), home: s.home });
  assert.equal(second.org.missing, true);
  assert.equal(second.org.sha, undefined);
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org')));
  assert.match(mapOf(j), /## Organization: .* @ v1\nNot pinned: /);
});

test('org_guidance added to the config mid-job stays absent for that job', () => {
  const s = orgSource();
  const j = job();
  const first = pin(j, s, undefined);
  const second = pinJob({ dir: j.jobDir, jobId: '041-cart', repos: [j.main, { name: 'pagos-api', checkout: null, reason: 'x' }], previous: first, org: orgOf(s), home: s.home });
  assert.equal(second.org, undefined);
  assert.doesNotMatch(mapOf(j), /Organization/);
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org')));
});

test('more than 200 files: the extras are not copied and go on the Skipped line', () => {
  const files = Object.fromEntries(Array.from({ length: 203 }, (_, i) => [`standards/s${String(i).padStart(3, '0')}.md`, `# ${i}\n`]));
  const s = orgSource(files);
  const j = job();
  const g = pin(j, s, orgOf(s));
  assert.equal(g.org.skipped.length, 3);
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org/standards/s202.md')));
  assert.match(mapOf(j), /Skipped: standards\/s200\.md \(over 200 files\), standards\/s201\.md \(over 200 files\), standards\/s202\.md/);
});

test('without org_guidance nothing changes: no org key, no section', () => {
  const s = orgSource();
  const j = job();
  const g = pin(j, s, undefined);
  assert.equal(g.org, undefined);
  assert.doesNotMatch(mapOf(j), /Organization/);
  assert.ok(!existsSync(join(j.jobDir, 'guidance/org')));
});

test('the same source gives the same map text on two job folders', () => {
  const s = orgSource();
  const a = job();
  const b = job();
  pin(a, s, orgOf(s));
  pin(b, s, orgOf(s));
  const section = (j) => mapOf(j).split('\n\n').find((p) => p.startsWith('## Organization'));
  assert.ok(section(a));
  assert.equal(section(a), section(b));
});

test('renderGuidance puts a missing organization first', () => {
  const text = renderGuidance('041-cart', [{ name: 'tienda-web', ok: true, ref: 'origin/main', sha: 'a'.repeat(40), fetched: true, guides: { root: [], folders: [], rules: [], skills: [], adrs: [], map: null, review: null, empty: true, skipped: [] } }], { repo: 'acme/eng-standards', ref: 'v3', ok: false, reason: 'no access' });
  assert.match(text, /## Organization: acme\/eng-standards @ v3\nNot pinned: no access\n/);
});
