// A branch that changes only documentation does not need the repository's checks: the gate records "Checks skipped: only
// documentation changed (<n> files)" with the list and passes. Anything else runs them as always: a mixed diff, a deleted or renamed
// code file (the old path is code), an empty diff, a job that fixes the base. Real git, real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { gateFixture } from './helpers/gate-fixture.js';
import { ID, MAIN, git, ok, repo, setup } from './helpers/repos-job.js';
import { gateFacts, ownChecksPassed } from '../factory/lib/red-base.js';
import { checksInputs, testedBy } from '../factory/lib/check-stamp.js';

const marks = () => mkdtempSync(join(tmpdir(), 'docs-only-'));
const checks = (dir) => `#!/bin/sh\ntouch "${dir}/ran"\nexit 0\n`;
const SKIPPED = /^Checks skipped: only documentation changed \((\d+) files?\)$/m;

function commit(wt, files = {}, { remove = [], rename = [] } = {}) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(wt, rel)), { recursive: true });
    writeFileSync(join(wt, rel), text);
  }
  for (const rel of remove) rmSync(join(wt, rel));
  for (const [from, to] of rename) { mkdirSync(dirname(join(wt, to)), { recursive: true }); git(wt, 'mv', from, to); }
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'work');
}

/** A single-repository job at the gate whose base already has src/app.js, docs/old.md and README.md. */
function fixture({ docsPaths } = {}) {
  const dir = marks();
  const t = gateFixture(checks(dir));
  if (docsPaths !== undefined) {
    const file = join(t.root, 'factory/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.checks = { ...config.checks, docs_paths: docsPaths };
    writeFileSync(file, JSON.stringify(config));
  } else {
    const file = join(t.root, 'factory/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    delete config.checks?.docs_paths; // this repository's own list is not the default under test
    writeFileSync(file, JSON.stringify(config));
  }
  commit(t.root, { 'src/app.js': 'a\n', 'docs/old.md': 'old\n', 'README.md': 'r\n' });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: t.root });
  execFileSync('git', ['fetch', '-q', 'origin'], { cwd: t.root });
  git(t.worktree, 'reset', '-q', '--hard', 'origin/main');
  t.ran = () => existsSync(join(dir, 'ran'));
  return t;
}

test('only documentation changed: the checks do not run, the gate passes and says which files', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n', 'docs/new.md': 'n\n' });
  const res = t.gate();
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.equal(t.ran(), false, 'checks.sh did not run');
  const report = t.report();
  assert.match(report, /^GATE: PASS$/m);
  assert.equal(SKIPPED.exec(report)?.[1], '2');
  assert.match(report, /^- README\.md$/m);
  assert.match(report, /^- docs\/new\.md$/m);
  assert.match(report, /^Checks exit code: 0$/m, 'nothing ran, nothing failed: the line the base check reads stays');
  assert.match(report, /^\| Checks \| skipped: only documentation changed \(2 files\) \|$/m);
});

test('the skipped report keeps the lines the merge reuse reads: the tested head and the checks inputs', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' });
  assert.equal(t.gate().status, 0);
  const stamp = testedBy(t.report());
  assert.equal(stamp.head, t.head());
  assert.equal(stamp.inputs, checksInputs(t.root), 'the stamp the merge compares with');
  assert.match(stamp.inputs ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.match(t.report(), /^Checks skipped: only documentation changed \(1 file\)$/m, 'singular for one file');
});

test('a mixed diff runs the checks', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n', 'src/app.js': 'b\n' });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
  assert.doesNotMatch(t.report(), /Checks skipped/);
  assert.match(t.report(), /^Checks exit code: 0$/m);
});

test('a deleted code file runs the checks, even when everything else is documentation', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' }, { remove: ['src/app.js'] });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
});

test('a code file renamed to a documentation name runs the checks (the old path is code)', () => {
  const t = fixture();
  commit(t.worktree, {}, { rename: [['src/app.js', 'docs/app.md']] });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
});

test('a deleted documentation file is documentation only', () => {
  const t = fixture();
  commit(t.worktree, {}, { remove: ['docs/old.md'] });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), false);
  assert.match(t.report(), SKIPPED);
});

test('an empty diff is not documentation only: the checks run', () => {
  const t = fixture();
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
  assert.doesNotMatch(t.report(), /Checks skipped/);
});

test('.txt, .mdx and config files are not documentation by default', () => {
  for (const file of ['requirements.txt', 'page.mdx', 'package.json', 'ci.yml']) {
    const t = fixture();
    commit(t.worktree, { [file]: 'x\n' });
    assert.equal(t.gate().status, 0);
    assert.equal(t.ran(), true, file);
  }
});

test('checks.docs_paths replaces the default list', () => {
  const t = fixture({ docsPaths: ['docs/**/*.md'] });
  commit(t.worktree, { 'docs/new.md': 'n\n' });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), false, 'a listed path is documentation');
  const u = fixture({ docsPaths: ['docs/**/*.md'] });
  commit(u.worktree, { 'README.md': 'changed\n' });
  assert.equal(u.gate().status, 0);
  assert.equal(u.ran(), true, 'README.md is not in the list, so it is not documentation here');
});

test('checks.docs_paths [] turns the skip off', () => {
  const t = fixture({ docsPaths: [] });
  commit(t.worktree, { 'README.md': 'changed\n' });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
  assert.doesNotMatch(t.report(), /Checks skipped/);
});

test('a documentation-only branch with uncommitted work still fails the gate', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' });
  writeFileSync(join(t.worktree, 'stray.js'), 'x\n');
  const res = t.gate();
  assert.equal(res.status, 1);
  assert.match(t.report(), /^Uncommitted changes: commit them/m);
});

test('a job that fixes the base is judged on everything: its checks run', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' });
  const file = join(t.jobDir, 'job.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), base_fix: true }));
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
});

test('the checks slot is not taken when nothing runs', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' });
  const lock = join(marks(), 'checks.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() }));
  Object.assign(t.env, { EMINZO_CHECKS_LOCK: lock, EMINZO_CHECKS_WAIT_MS: '200', EMINZO_CHECKS_POLL_MS: '30' });
  assert.equal(t.gate().status, 0, 'a busy slot does not hold back a gate that has nothing to run');
});

// --- several repositories ----------------------------------------------------------------------------------------------------

function commitMulti(wt, files) {
  commit(wt, files);
}

test('a job of several repositories decides per repository: the documentation-only one is skipped, the others run', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  const dir = marks();
  t.env.MARKS = dir;
  mkdirSync(join(t.checkout('api'), 'factory'), { recursive: true });
  const script = (label) => `#!/bin/sh\ntouch "$MARKS/${label}"\nexit 0\n`;
  writeFileSync(join(t.checkout('api'), 'factory/checks.sh'), script('api'));
  writeFileSync(join(t.root, 'factory/checks.sh'), script('main'));
  for (const file of [join(t.root, 'factory/config.json'), join(t.checkout('api'), 'factory/config.json')]) {
    if (!existsSync(file)) continue;
    const config = JSON.parse(readFileSync(file, 'utf8'));
    delete config.checks?.docs_paths;
    writeFileSync(file, JSON.stringify(config));
  }
  commitMulti(t.wt('api'), { 'README.md': 'docs only\n' });
  commitMulti(t.worktree, { 'src/x.js': 'code\n' });
  t.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; });
  const res = spawnSync('sh', [join(repo, 'factory/bin/gate'), ID], { cwd: t.root, env: t.env, encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.equal(existsSync(join(dir, 'api')), false, 'api: documentation only, skipped');
  assert.equal(existsSync(join(dir, 'main')), true, 'main: code changed, ran');
  const api = readFileSync(join(t.jobDir, 'round-1/checks-api.md'), 'utf8');
  assert.match(api, /^GATE: PASS$/m);
  assert.match(api, SKIPPED);
  assert.doesNotMatch(readFileSync(join(t.jobDir, `round-1/checks-${MAIN}.md`), 'utf8'), /Checks skipped/);
  const sum = readFileSync(join(t.jobDir, 'round-1/checks.md'), 'utf8');
  assert.match(sum, /^GATE: PASS$/m);
  assert.match(sum, /\| api \| .*\| pass \(checks skipped: only documentation changed\) \|/);
});

test('a skipped gate that fails on something else still reads as "the checks passed" to the base check (never held on a red base)', () => {
  const t = fixture();
  commit(t.worktree, { 'README.md': 'changed\n' });
  writeFileSync(join(t.worktree, 'stray.js'), 'x\n');
  assert.equal(t.gate().status, 1);
  const facts = gateFacts(t.report());
  assert.equal(facts.exit, 0, 'job.js: facts.exit === 0 is `own`, not a wait on the base');
  assert.deepEqual(facts.other, ['uncommitted changes']);
  assert.match(ownChecksPassed(facts), /the checks passed; the gate failed on uncommitted changes/);
  assert.match(t.report(), SKIPPED, 'the skip line is still there');
});

test('a symlink named like documentation is not documentation (it can point at code)', () => {
  const t = fixture();
  symlinkSync('../src/app.js', join(t.worktree, 'docs/app.md'));
  git(t.worktree, 'add', '-A');
  git(t.worktree, 'commit', '-q', '-m', 'link');
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran(), true);
});

test('an installed related repository uses the docs_paths of its own config', () => {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  const dir = marks();
  t.env.MARKS = dir;
  mkdirSync(join(t.checkout('api'), 'factory'), { recursive: true });
  writeFileSync(join(t.checkout('api'), 'factory/checks.sh'), `#!/bin/sh\ntouch "$MARKS/api"\nexit 0\n`);
  writeFileSync(join(t.checkout('api'), 'factory/config.json'), JSON.stringify({ base: 'origin/main', checks: { docs_paths: ['only-this.md'] } }));
  writeFileSync(join(t.root, 'factory/checks.sh'), '#!/bin/sh\nexit 0\n');
  commit(t.wt('api'), { 'README.md': 'docs\n' });
  t.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; });
  const res = spawnSync('sh', [join(repo, 'factory/bin/gate'), ID], { cwd: t.root, env: t.env, encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.equal(existsSync(join(dir, 'api')), true, 'README.md is not in the api factory\'s own list, so its checks ran (the default would have skipped them)');
});
