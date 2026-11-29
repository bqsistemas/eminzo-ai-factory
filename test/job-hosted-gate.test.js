// Related repositories phase 6 (part A): what a hosted job is checked against. Its gate runs a checks script generated from the
// files of ITS worktree (not this repository's checks.sh), its base is the related repository's default branch, and the settings
// of the main repository (protected tests, visual check, base check) do not apply. Real git, fake gh: no network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ID, PLAN_HOSTED, SPEC, ok, setup } from './helpers/delegation-harness.js';
import { git, relatedCheckout } from './helpers/hosted-checkout.js';
import { baseOf, createHostedWorktree, hostedChecks, removeHostedWorktree } from '../factory/lib/hosted.js';
import { checksInputs } from '../factory/lib/check-stamp.js';
import { ownWorktree } from '../factory/lib/job.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const HID = '007-hosted-docs';
const NODE = (test = 'node -e "console.log(\'hosted suite ran\')"') => ({ 'package.json': JSON.stringify({ name: 'docs', scripts: { test } }, null, 2), 'README.md': '# docs\n' });
const PLAN_MD = '# Plan\n\n## Files that change\nx\n\n## Order of work\nx\n\n## Risks\nx\n\n## Proof\nx\n';

/** The origin job approved and delegated; the hosted job sits at spec with a clean worktree. `team` and `files` shape the config and the related checkout. */
function delegated({ files, team = {}, checkout = {} } = {}) {
  const docs = relatedCheckout({ files, ...checkout });
  // The main checkout's own checks must never run for a hosted job: they leave a marker, and fail.
  const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true, local: () => ({ related_checkouts: { 'acme/docs': docs.local } }), env: docs.env, team });
  mkdirSync(join(t.root, 'factory'), { recursive: true });
  writeFileSync(join(t.root, 'factory/checks.sh'), '#!/bin/sh\ntouch "$FACTORY_ROOT/main-checks-ran"\nexit 1\n');
  ok(t.job(ID, 'delegate'));
  const hdir = join(t.root, 'factory/jobs', HID);
  const wt = join(t.root, '.worktrees', 'hosted', 'docs', HID);
  const hjob = () => JSON.parse(readFileSync(join(hdir, 'job.json'), 'utf8'));
  const api = {
    t, docs, hdir, wt, hjob,
    patch(fn) { const j = hjob(); fn(j); writeFileSync(join(hdir, 'job.json'), JSON.stringify(j, null, 2)); },
    commit(fileMap, message = 'work') {
      for (const [rel, text] of Object.entries(fileMap)) { mkdirSync(join(wt, rel, '..'), { recursive: true }); writeFileSync(join(wt, rel), text); }
      git(wt, 'add', '-A');
      git(wt, 'commit', '-q', '-m', message);
    },
    atGate() { api.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; }); },
    gate: () => spawnSync('sh', [join(repo, 'factory/bin/gate'), HID], { encoding: 'utf8', cwd: t.root, env: t.env }),
    hjobCmd: (...args) => t.job(HID, ...args),
    report: (rel = 'round-1/checks.md') => readFileSync(join(hdir, rel), 'utf8'),
  };
  return api;
}

describe('hosted job: the gate', () => {
  test('runs the checks generated for the stack of the hosted worktree, not this repository checks.sh', () => {
    const h = delegated({ files: NODE() });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    const res = h.gate();
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.equal(res.stdout.trim(), `${HID} GATE: PASS`);
    const report = h.report();
    assert.match(report, /^GATE: PASS/);
    assert.match(report, /^Checks exit code: 0$/m);
    assert.match(report, /hosted suite ran/);
    assert.match(report, new RegExp(`^Tested head: ${git(h.wt, 'rev-parse', 'HEAD')}$`, 'm'));
    assert.match(report, new RegExp(`^Checks base: ${git(h.docs.path, 'rev-parse', 'origin/main')}$`, 'm'));
    assert.equal(existsSync(join(h.t.root, 'main-checks-ran')), false, 'this repository checks.sh must not run');
    const script = readFileSync(join(h.hdir, 'checks.sh'), 'utf8');
    assert.match(script, /npm test/);
    assert.doesNotMatch(report, /Verification: none/);
  });

  test('a failing generated check fails the gate', () => {
    const h = delegated({ files: NODE('node -e "process.exit(3)"') });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    const res = h.gate();
    assert.equal(res.status, 1, `${res.stdout}\n${res.stderr}`);
    assert.match(h.report(), /^GATE: FAIL/);
    assert.match(h.report(), /^Checks exit code: 3$/m);
  });

  test('the script is regenerated on every run from the files of the worktree', () => {
    const h = delegated({ files: NODE() });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    h.gate();
    const first = readFileSync(join(h.hdir, 'checks.sh'), 'utf8');
    h.commit({ 'package.json': JSON.stringify({ name: 'docs', scripts: { lint: 'echo lint', test: 'echo hi' } }) });
    h.gate();
    assert.notEqual(readFileSync(join(h.hdir, 'checks.sh'), 'utf8'), first);
    assert.match(readFileSync(join(h.hdir, 'checks.sh'), 'utf8'), /npm run lint/);
  });

  test('the check stamp inputs include the generated script, and a changed script changes them', () => {
    const h = delegated({ files: NODE() });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    h.gate();
    const a = /^Checks inputs: (\S+)$/m.exec(h.report())[1];
    assert.notEqual(a, checksInputs(h.t.root), 'not the inputs of the main checkout alone');
    h.commit({ 'package.json': JSON.stringify({ name: 'docs', scripts: { lint: 'echo lint', test: 'echo hi' } }) });
    h.gate();
    assert.notEqual(/^Checks inputs: (\S+)$/m.exec(h.report())[1], a);
  });

  test('a repository with no way to run tests passes with "no automatic verification", on the report and in job.json', () => {
    const h = delegated();
    h.atGate();
    h.commit({ 'notes.md': 'x\n' });
    const res = h.gate();
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const report = h.report();
    assert.match(report, /^GATE: PASS/);
    assert.match(report, /^Verification: none \(no automatic verification/m);
    assert.equal(h.t.job(HID, 'sync').status, 0);
    assert.equal(h.hjob().gate, 'PASS');
    assert.equal(h.hjob().gate_verification, 'none');
  });

  test('the protected tests of this repository do not apply', () => {
    const h = delegated({ files: NODE(), team: { protected_tests: ['README.md'] } });
    h.atGate();
    h.commit({ 'README.md': '# changed\n' });
    const res = h.gate();
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(h.report(), /^Protected test violations: none$/m);
  });

  test('uncommitted work still fails the gate', () => {
    const h = delegated({ files: NODE() });
    h.atGate();
    writeFileSync(join(h.wt, 'loose.js'), 'x\n');
    assert.equal(h.gate().status, 1);
    assert.match(h.report(), /uncommitted: loose\.js/);
  });

  test('the visual check of this repository is not run for a hosted job', () => {
    const h = delegated({ files: NODE() });
    h.patch((j) => { j.intake.surfaces = ['ui']; });
    const cfg = join(h.t.root, 'factory/config.json');
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), visual: { command: 'exit 9', budget_ms: 1000 } }));
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    assert.equal(h.gate().status, 0);
    assert.doesNotMatch(h.report(), /Visual check/);
  });
});

describe('hosted job: the base', () => {
  test('baseOf is the related default branch for a hosted job and the configured base for any other', () => {
    assert.deepEqual(baseOf({ base: 'origin/main' }, { id: 'x', hosted: { base: 'origin/trunk', base_branch: 'trunk' } }), { base: 'origin/trunk', remote: 'origin', branch: 'trunk' });
    assert.deepEqual(baseOf({ base: 'upstream/dev' }, { id: 'x' }), { base: 'upstream/dev', remote: 'upstream', branch: 'dev' });
    assert.throws(() => baseOf({ base: 'origin/main' }, { id: 'x', hosted: { repo: 'a/b' } }), /no base/);
  });

  test('round context and the changed files are taken against the related default branch', () => {
    const h = delegated({ files: NODE(), checkout: { base: 'trunk' } });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    h.gate();
    const context = h.report('round-1/context.md');
    assert.match(context, /index\.js/);
    assert.doesNotMatch(context, /^unknown/m);
  });

  test('job <id> base answers own without running anything, and a failed gate goes back to the builder without asking', () => {
    const h = delegated({ files: NODE('node -e "process.exit(3)"') });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    assert.equal(h.gate().status, 1);
    const res = h.hjobCmd('base');
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /^own: .*no factory/);
    assert.equal(h.hjob().base_check.verdict, 'own');
    assert.equal(existsSync(join(h.t.root, 'main-checks-ran')), false);
    assert.equal(existsSync(join(h.t.root, '.worktrees/.base')), false);
  });

  test('a failed gate goes to build with no base answer (assertBaseAnswered does not apply)', () => {
    const h = delegated({ files: NODE('node -e "process.exit(3)"') });
    h.atGate();
    h.commit({ 'index.js': 'x\n' });
    h.gate();
    const res = h.hjobCmd('to', 'build');
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.equal(h.hjob().stage, 'build');
  });
});

describe('hosted job: selfcheck', () => {
  test('acceptance criteria are found with the pattern of the stack (python: test_ac_1) and the protected tests are not looked at', () => {
    const files = { 'pytest.ini': '[pytest]\n', 'README.md': '# docs\n' };
    const h = delegated({ files, team: { protected_tests: ['README.md'], selfcheck: { ac_pattern: 'NEVER-\\d+' } } });
    h.patch((j) => { j.stage = 'build'; j.round = 1; });
    writeFileSync(join(h.hdir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    writeFileSync(join(h.hdir, 'plan.md'), PLAN_MD);
    h.commit({ 'tests/test_docs.py': 'def test_ac_1():\n    assert True\n', 'README.md': '# changed\n' });
    const res = h.hjobCmd('selfcheck');
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /selfcheck: ok/);
  });

  test('an AC with no test is still a problem, against the related base', () => {
    const h = delegated({ files: NODE() });
    h.patch((j) => { j.stage = 'build'; j.round = 1; });
    writeFileSync(join(h.hdir, 'spec.md'), '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n- AC-2: and this.\n');
    writeFileSync(join(h.hdir, 'plan.md'), PLAN_MD);
    h.commit({ 'index.test.js': "test('AC-1: ok', () => {});\n" });
    const res = h.hjobCmd('selfcheck');
    assert.equal(res.status, 1);
    assert.match(res.stdout, /AC-2 has no test/);
    assert.doesNotMatch(res.stdout, /AC-1 has no test/);
    assert.match(res.stdout, /origin\/main/);
  });
});

describe('hosted job: the worktree', () => {
  test('removing it goes through the related checkout and leaves no registered worktree behind', () => {
    const h = delegated();
    const job = h.hjob();
    removeHostedWorktree(job, undefined, h.t.root);
    assert.equal(existsSync(h.wt), false);
    assert.equal(git(h.docs.path, 'worktree', 'list', '--porcelain').includes(h.wt), false);
  });

  test('without the related checkout the folder is deleted, with a warning and no error', () => {
    const h = delegated();
    const job = h.hjob();
    const moved = `${h.docs.path}-moved`;
    spawnSync('mv', [h.docs.path, moved]);
    const warnings = [];
    assert.doesNotThrow(() => removeHostedWorktree(job, (text) => warnings.push(text), h.t.root));
    assert.equal(existsSync(h.wt), false);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /warning:.*checkout/);
    // a worktree that is already gone is not an error either
    assert.doesNotThrow(() => removeHostedWorktree(job, () => {}, h.t.root));
  });

  test('a worktree folder deleted by hand is pruned from the checkout', () => {
    const h = delegated();
    const job = h.hjob();
    spawnSync('rm', ['-rf', h.wt]);
    removeHostedWorktree(job, () => {}, h.t.root);
    assert.equal(git(h.docs.path, 'worktree', 'list', '--porcelain').includes(h.wt), false);
  });

  test('creating a worktree again for a branch that exists uses it (a rerun after the folder was lost)', () => {
    const h = delegated();
    spawnSync('rm', ['-rf', h.wt]);
    git(h.docs.path, 'worktree', 'prune');
    const saved = { ...process.env };
    Object.assign(process.env, h.docs.env);
    let recorded;
    try {
      recorded = createHostedWorktree({ checkout: h.docs.path, worktree: h.wt, id: HID, repo: 'acme/docs' });
    } finally {
      for (const key of Object.keys(h.docs.env)) { if (key in saved) process.env[key] = saved[key]; else delete process.env[key]; }
    }
    assert.deepEqual(recorded, { base: 'origin/main', base_branch: 'main', remote: 'origin' });
    assert.equal(git(h.wt, 'rev-parse', '--abbrev-ref', 'HEAD'), `factory/${HID}`);
  });
});

describe('hosted job: its own worktree', () => {
  test('ownWorktree accepts the hosted path on its branch and refuses any other', () => {
    const h = delegated();
    const c = { root: h.t.root };
    assert.doesNotThrow(() => ownWorktree(c, h.hjob()));
    assert.throws(() => ownWorktree(c, { ...h.hjob(), worktree: join(h.t.root, '.worktrees', HID) }), /not .*hosted/);
    git(h.wt, 'checkout', '-q', '-b', 'other');
    assert.throws(() => ownWorktree(c, h.hjob()), /not on factory/);
  });
});

describe('hosted job: the checks of a stack', () => {
  test('hostedChecks reads the manifest of the worktree: node, python and none', () => {
    const h = delegated({ files: NODE() });
    assert.equal(hostedChecks(h.wt).stack, 'node');
    assert.equal(hostedChecks(h.wt).verification, 'stack');
    const none = delegated();
    assert.equal(hostedChecks(none.wt).stack, 'none');
    assert.equal(hostedChecks(none.wt).verification, 'none');
    const py = delegated({ files: { 'pytest.ini': '[pytest]\n' } });
    assert.equal(hostedChecks(py.wt).acPattern, '(?:AC-|test_ac_)\\d+');
  });
});
