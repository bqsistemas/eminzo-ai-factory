// The gate of a multi-repository job: one pass over every repository, taking the machine checks slot once. Each repository has its
// own report (round-N/checks-<name>.md and .log) and the aggregate round-N/checks.md passes only when every repository passes.
// Real git, real engine; gh is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ID, MAIN, git, ok, repo, setup } from './helpers/repos-job.js';
import { gate, runChecks, SECRET_ENV } from '../factory/lib/gate.js';
import { checksInputs } from '../factory/lib/check-stamp.js';
import { ChecksBusy } from '../factory/lib/checks-lock.js';

const PASS = (label) => `#!/bin/sh\necho "${label} ran in $(pwd) root=$FACTORY_ROOT"\ntouch "$MARKS/${label}"\nexit 0\n`;
const FAIL = (label) => `#!/bin/sh\necho "${label} broke"\ntouch "$MARKS/${label}"\nexit 3\n`;
const NODE = (test = 'node -e "console.log(\'docs suite ran\')"') => JSON.stringify({ name: 'docs', scripts: { test } }, null, 2);

/** A multi-repository job at the gate: api (factory), docs (no factory) and the main repository, each with its checks. */
function atGate({ api = PASS('api'), main = PASS('main'), docsFiles = null, related } = {}) {
  const t = setup(related ? { related } : undefined);
  ok(t.job(ID, 'to', 'build'));
  const marks = mkdtempSync(join(tmpdir(), 'gate-marks-'));
  t.marks = marks;
  t.env.MARKS = marks;
  mkdirSync(join(t.checkout('api'), 'factory'), { recursive: true });
  writeFileSync(join(t.checkout('api'), 'factory/checks.sh'), api);
  writeFileSync(join(t.root, 'factory/checks.sh'), main);
  if (docsFiles) commit(t.wt('docs'), docsFiles);
  t.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; });
  t.ran = (label) => existsSync(join(marks, label));
  t.gate = (...a) => spawnSync('sh', [join(repo, 'factory/bin/gate'), ID, ...a], { cwd: t.root, env: t.env, encoding: 'utf8' });
  t.report = (rel = 'round-1/checks.md') => readFileSync(join(t.jobDir, rel), 'utf8');
  return t;
}

function commit(wt, files, message = 'work') {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(wt, rel, '..'), { recursive: true });
    writeFileSync(join(wt, rel), text);
  }
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', message);
}

test('a passing gate writes a report per repository and an aggregate that passes', () => {
  const t = atGate({ docsFiles: { 'package.json': NODE() } });
  const res = t.gate();
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.equal(res.stdout.trim(), `${ID} GATE: PASS`);
  const sum = t.report();
  assert.match(sum, /^GATE: PASS$/m);
  assert.match(sum, /3 repositories: 3 passed\./);
  assert.match(sum, /^\| Repository \| Checks \| Result \| Tested head \| Report \|$/m);
  for (const [name, kind] of [['api', 'factory'], ['docs', 'generated'], [MAIN, 'factory']]) {
    const body = t.report(`round-1/checks-${name}.md`);
    assert.match(body, /^GATE: PASS$/m);
    assert.match(body, new RegExp(`^Repository: ${name} \\(acme/${name}\\) · Checks: ${kind}$`, 'm'));
    assert.ok(existsSync(join(t.jobDir, `round-1/checks-${name}.log`)), `${name} log`);
    assert.match(sum, new RegExp(`\\| ${name} \\| .*pass.*checks-${name}\\.md \\|`));
  }
  assert.match(t.report('round-1/checks-api.md'), new RegExp(`^Tested head: ${git(t.wt('api'), 'rev-parse', 'HEAD')}$`, 'm'));
  assert.match(t.report(`round-1/checks-${MAIN}.md`), new RegExp(`^Tested head: ${git(t.worktree, 'rev-parse', 'HEAD')}$`, 'm'));
});

test('a repository with a factory runs the checks.sh of its checkout in its worktree, with FACTORY_ROOT set to the checkout', () => {
  const t = atGate();
  assert.equal(t.gate().status, 0);
  const log = readFileSync(join(t.jobDir, 'round-1/checks-api.log'), 'utf8');
  assert.ok(log.includes(`api ran in ${git(t.wt('api'), 'rev-parse', '--show-toplevel')} root=${t.checkout('api')}`), log);
  const main = readFileSync(join(t.jobDir, `round-1/checks-${MAIN}.log`), 'utf8');
  assert.ok(main.includes(`root=${t.root}`), main);
});

test('the checks.sh of the related worktree is never the one that runs', () => {
  const t = atGate({ api: PASS('api') });
  commit(t.wt('api'), { 'factory/checks.sh': '#!/bin/sh\ntouch "$MARKS/planted"\nexit 0\n' });
  assert.equal(t.gate().status, 0);
  assert.equal(t.ran('planted'), false);
  assert.equal(t.ran('api'), true);
});

test('a repository without a factory runs generated checks from its own files, written to the job folder on every run', () => {
  const t = atGate({ docsFiles: { 'package.json': NODE() } });
  assert.equal(t.gate().status, 0);
  assert.match(readFileSync(join(t.jobDir, 'round-1/checks-docs.log'), 'utf8'), /docs suite ran/);
  const first = readFileSync(join(t.jobDir, 'checks-docs.sh'), 'utf8');
  assert.match(first, /npm test/);
  commit(t.wt('docs'), { 'package.json': JSON.stringify({ name: 'docs', scripts: { lint: 'echo lint', test: 'echo hi' } }) });
  assert.equal(t.gate().status, 0);
  assert.notEqual(readFileSync(join(t.jobDir, 'checks-docs.sh'), 'utf8'), first);
});

test('the generated checks stamp their inputs with the script, so a changed script changes the stamp', () => {
  const t = atGate({ docsFiles: { 'package.json': NODE() } });
  t.gate();
  const stamp = (name) => /^Checks inputs: (\S+)$/m.exec(t.report(`round-1/checks-${name}.md`))[1];
  const a = stamp('docs');
  assert.notEqual(a, stamp(MAIN));
  assert.equal(stamp(MAIN), checksInputs(t.root));
  assert.equal(stamp('api'), checksInputs(t.checkout('api')));
  commit(t.wt('docs'), { 'package.json': JSON.stringify({ name: 'docs', scripts: { lint: 'echo lint', test: 'echo hi' } }) });
  t.gate();
  assert.notEqual(stamp('docs'), a);
});

test('a repository with no way to run tests passes with "no automatic verification", flagged on its report and the aggregate', () => {
  const t = atGate();
  const res = t.gate();
  assert.equal(res.status, 0, res.stderr);
  const docs = t.report('round-1/checks-docs.md');
  assert.match(docs, /^GATE: PASS$/m);
  assert.match(docs, /^Repository: docs \(acme\/docs\) · Checks: none$/m);
  assert.match(docs, /^Verification: none \(no automatic verification/m);
  assert.match(t.report(), /^Verification: none \(docs\)$/m);
});

test('one failing repository fails the aggregate, and every repository still runs so one round reports every failure', () => {
  const t = atGate({ api: FAIL('api'), docsFiles: { 'package.json': NODE('node -e "process.exit(5)"') } });
  const res = t.gate();
  assert.equal(res.status, 1, res.stderr);
  assert.equal(res.stdout.trim(), `${ID} GATE: FAIL`);
  assert.ok(t.ran('api') && t.ran('main'));
  const sum = t.report();
  assert.match(sum, /^GATE: FAIL$/m);
  assert.match(sum, /3 repositories: 1 passed, 2 failed \(api, docs\)\./);
  assert.match(t.report('round-1/checks-api.md'), /^GATE: FAIL$/m);
  assert.match(t.report('round-1/checks-api.md'), /^Checks exit code: 3$/m);
  assert.match(t.report('round-1/checks-docs.md'), /^Checks exit code: 1$/m);
  assert.match(t.report(`round-1/checks-${MAIN}.md`), /^GATE: PASS$/m);
});

test('the checks of another repository get no secrets of this machine, but the main repository checks see its environment as before', () => {
  const dump = '#!/bin/sh\necho "token=[$GH_TOKEN] discord=[$FACTORY_DISCORD_WEBHOOK_URL] other=[$FACTORY_SOMETHING] root=[$FACTORY_ROOT]"\nexit 0\n';
  const t = atGate({ api: dump, main: dump, docsFiles: { 'package.json': NODE('echo "token=[$GH_TOKEN] root=[$FACTORY_ROOT]"') } });
  Object.assign(t.env, { GH_TOKEN: 'sekret', FACTORY_DISCORD_WEBHOOK_URL: 'hook', FACTORY_SOMETHING: 'x' });
  assert.equal(t.gate().status, 0);
  const log = (n) => readFileSync(join(t.jobDir, `round-1/checks-${n}.log`), 'utf8');
  assert.ok(log('api').includes(`token=[] discord=[] other=[] root=[${t.checkout('api')}]`), log('api'));
  assert.ok(log('docs').includes('token=[] root=[]'), log('docs'));
  assert.ok(log(MAIN).includes('token=[sekret] discord=[hook]'), log(MAIN));
});

test('the protected tests of a related factory apply to that repository only; the main ones apply to the main repository only', () => {
  const t = atGate({ docsFiles: { 'test/guarded.test.js': '// docs file with the same name\n' } });
  commit(t.wt('api'), { 'test/guarded.test.js': '// changed\n' });
  assert.equal(t.gate().status, 1);
  assert.match(t.report('round-1/checks-api.md'), /^Protected test violations: $/m);
  assert.match(t.report('round-1/checks-api.md'), /^- M test\/guarded\.test\.js$/m);
  assert.match(t.report('round-1/checks-docs.md'), /^Protected test violations: none$/m);
  assert.match(t.report(`round-1/checks-${MAIN}.md`), /^Protected test violations: none$/m);
  assert.match(t.report(), /1 failed \(api\)/);
});

test('uncommitted work in a related worktree fails that repository', () => {
  const t = atGate();
  writeFileSync(join(t.wt('docs'), 'loose.md'), 'x\n');
  assert.equal(t.gate().status, 1);
  assert.match(t.report('round-1/checks-docs.md'), /uncommitted: loose\.md/);
  assert.match(t.report(), /1 failed \(docs\)/);
});

test('the base of a related repository is its own: the checks base is the merge base with its remote branch', () => {
  const t = atGate();
  t.gate();
  const base = git(t.checkout('docs'), 'rev-parse', 'origin/main');
  assert.match(t.report('round-1/checks-docs.md'), new RegExp(`^Checks base: ${base}$`, 'm'));
});

test('a merged repository is left out, and `only` limits the repositories that run', () => {
  const t = atGate();
  t.patch((j) => { j.repos.find((r) => r.name === 'docs').merged = true; });
  assert.equal(t.gate().status, 0);
  assert.equal(existsSync(join(t.jobDir, 'round-1/checks-docs.md')), false);
  assert.match(t.report(), /2 repositories: 2 passed\./);
  const job = t.json();
  const out = join(t.jobDir, 'only.md');
  assert.equal(gate(t.root, job, out, { only: ['api'] }), true);
  assert.match(readFileSync(out, 'utf8'), /1 repository: 1 passed\./);
  assert.equal(existsSync(join(t.jobDir, 'only-docs.md')), false);
  assert.ok(existsSync(join(t.jobDir, 'only-api.md')));
});

test('a busy checks slot: nothing runs and nothing is written, for any repository, and the exit is 4', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'checks.lock');
  const t = atGate();
  Object.assign(t.env, { EMINZO_CHECKS_LOCK: lock, EMINZO_CHECKS_WAIT_MS: '300', EMINZO_CHECKS_POLL_MS: '30' });
  writeFileSync(lock, JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() }));
  const before = t.raw();
  const res = t.gate();
  assert.equal(res.status, 4, res.stderr);
  assert.match(res.stdout, /GATE: WAITING for the checks slot held by other\/repo 007-other/);
  assert.equal(t.ran('api') || t.ran('main'), false);
  assert.equal(existsSync(join(t.jobDir, 'round-1')), false, 'no report of any repository');
  assert.equal(t.raw(), before);
});

test('the slot is taken once for the whole gate, and a caller that holds it is not made to wait', () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'checks.lock');
  const seen = join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'seen');
  const probe = (label) => `#!/bin/sh\ncat "${lock}" >> "${seen}"\necho >> "${seen}"\ntouch "$MARKS/${label}"\nexit 0\n`;
  const t = atGate({ api: probe('api'), main: probe('main') });
  Object.assign(t.env, { EMINZO_CHECKS_LOCK: lock });
  assert.equal(t.gate().status, 0);
  const records = readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(records.length, 2);
  assert.equal(records[0].started, records[1].started, 'one take held through both repositories');
  assert.equal(existsSync(lock), false, 'released');
  process.env.EMINZO_CHECKS_LOCK = lock;
  process.env.EMINZO_CHECKS_WAIT_MS = '300';
  try {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, repository: 'me', job: ID, kind: 'gate', started: new Date().toISOString() }));
    assert.equal(gate(t.root, t.json(), join(t.jobDir, 'round-1/held.md'), { slot: true }), true);
    assert.throws(() => gate(t.root, t.json(), join(t.jobDir, 'round-1/busy.md')), ChecksBusy);
  } finally {
    delete process.env.EMINZO_CHECKS_LOCK;
    delete process.env.EMINZO_CHECKS_WAIT_MS;
  }
});

test('runChecks: `script` replaces the checks.sh and `root` sets FACTORY_ROOT', () => {
  const dir = mkdtempSync(join(tmpdir(), 'run-checks-'));
  mkdirSync(join(dir, 'factory'));
  writeFileSync(join(dir, 'factory/checks.sh'), '#!/bin/sh\necho main\n');
  writeFileSync(join(dir, 'other.sh'), '#!/bin/sh\necho "other root=$FACTORY_ROOT"\n');
  const prev = process.env.FACTORY_ROOT;
  process.env.FACTORY_ROOT = '/inherited';
  try {
    assert.match(runChecks(dir, dir).output, /^main$/m);
    assert.match(runChecks(dir, dir, { script: join(dir, 'other.sh') }).output, /^other root=\/inherited$/m);
    assert.match(runChecks(dir, dir, { script: join(dir, 'other.sh'), root: '/given' }).output, /^other root=\/given$/m);
    assert.match(runChecks(dir, dir, { script: join(dir, 'other.sh'), dropEnv: ['FACTORY_ROOT'] }).output, /^other root=$/m);
  } finally {
    if (prev === undefined) delete process.env.FACTORY_ROOT; else process.env.FACTORY_ROOT = prev;
  }
});

test('SECRET_ENV is exported by gate.js and lists the machine secrets', () => {
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'FACTORY_DISCORD_WEBHOOK_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_ENTERPRISE_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'AZURE_CLIENT_SECRET']) assert.ok(SECRET_ENV.includes(name), name);
});

test('checksInputs: `extra` text is part of the hash; without it the hash is the one of before', () => {
  const t = atGate();
  const plain = checksInputs(t.root);
  assert.equal(checksInputs(t.root, { extra: [] }), plain);
  const a = checksInputs(t.root, { extra: [['generated/checks.sh', 'one']] });
  assert.notEqual(a, plain);
  assert.notEqual(checksInputs(t.root, { extra: [['generated/checks.sh', 'two']] }), a);
});
