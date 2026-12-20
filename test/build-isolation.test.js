// The build stage's OS write sandbox, run for real: the stage-guard hook wraps every build Bash call of a job in the sandbox of
// its isolation policy (isolation.js, sandbox.js) and the wrapped command is executed here. Verified on macOS (sandbox-exec);
// on Linux the same tests run when bwrap is installed (it is not on the machine this was written on, so they skip there).
// Targets outside the temp folders prove the default deny: a temp folder is writable by design, so a write there proves nothing.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decide } from '../factory/lib/stage-guard.js';
import { sandboxTool } from '../factory/lib/sandbox.js';
import { GIT_ENV, ID, buildSetup, git } from './helpers/guard-job.js';
import { INTAKE, ok, setup as jobSetup } from './helpers/job-harness.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
// The inner `node --test` must not think it is a child of this test run.
const { NODE_TEST_CONTEXT: _context, ...BASE_ENV } = process.env;
const tool = sandboxTool();
const skip = tool.reason ? `needs an OS sandbox: ${tool.reason}` : false;

// A folder next to the repository, outside every temp folder and outside the job fixtures.
const away = mkdtempSync(join(repo, '.sandbox-test-'));
after(() => rmSync(away, { recursive: true, force: true }));

/** The wrapped command of `command` for a job of the fixture `s` (the real hook decision, with the real sandbox probe). */
function wrapped(s, command, who = s) {
  const v = decide({ tool_name: 'Bash', tool_input: { command }, cwd: who.worktree, agent_transcript_path: who.transcript }, s.env, { probe: true });
  assert.equal(v.allow, true, v.deny);
  return v.updatedInput.command;
}
const exec = (s, command, who = s) => spawnSync('/bin/sh', ['-c', wrapped(s, command, who)], { cwd: who.worktree, encoding: 'utf8', env: { ...BASE_ENV, ...GIT_ENV } });
const execAsync = (s, command, who = s) => new Promise((resolve) => {
  const child = spawn('/bin/sh', ['-c', wrapped(s, command, who)], { cwd: who.worktree, env: { ...process.env, ...GIT_ENV } });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => resolve({ status, stderr }));
});

describe('build isolation with the real OS sandbox', { skip }, () => {
  test('a write inside the job worktree works; so do temp folders, build.md and plan.md', () => {
    const s = buildSetup();
    assert.equal(exec(s, 'echo x > notes.txt && mkdir -p dist && echo y >> dist/a.txt && cp notes.txt dist/n.txt').status, 0);
    assert.equal(readFileSync(join(s.worktree, 'dist/n.txt'), 'utf8'), 'x\n');
    assert.equal(exec(s, 'echo t > "$TMPDIR/sandbox-ok.txt" && rm "$TMPDIR/sandbox-ok.txt"').status, 0);
    assert.equal(exec(s, `echo 'STATUS: READY' > ${join(s.job, 'build.md')} && echo p > ${join(s.job, 'plan.md')}`).status, 0);
    assert.equal(readFileSync(join(s.job, 'build.md'), 'utf8'), 'STATUS: READY\n');
  });

  test('a shell that starts in the MAIN checkout runs in the job worktree; `cd ..` and writes to the main checkout stay denied (sandbox-exec on macOS, bwrap on Linux: whichever this machine has)', () => {
    const s = buildSetup();
    const fromMain = (command) => {
      const v = decide({ tool_name: 'Bash', tool_input: { command }, cwd: s.root, agent_transcript_path: s.transcript }, s.env, { probe: true });
      assert.equal(v.allow, true, v.deny);
      return spawnSync('/bin/sh', ['-c', v.updatedInput.command], { cwd: s.root, encoding: 'utf8', env: { ...BASE_ENV, ...GIT_ENV } });
    };
    const pwd = fromMain('pwd');
    assert.equal(pwd.status, 0, pwd.stderr);
    assert.equal(pwd.stdout.trim(), realpathSync(s.worktree));
    assert.equal(fromMain('echo x > made.txt').status, 0);
    assert.equal(existsSync(join(s.worktree, 'made.txt')), true, 'it wrote in the worktree, not in the main checkout');
    assert.equal(existsSync(join(s.root, 'made.txt')), false);
    for (const command of ['cd .. && cd .. && echo x > escaped.txt', `echo x > ${join(s.root, 'src/app.js')}`, `cd ${s.root} && touch escaped.txt`]) {
      assert.notEqual(fromMain(command).status, 0, command);
    }
    assert.equal(existsSync(join(s.root, 'escaped.txt')), false);
    assert.equal(readFileSync(join(s.root, 'src/app.js'), 'utf8'), 'x\n');
  });

  test('a write in the main checkout is denied, however it is made; reads stay open', () => {
    const s = buildSetup();
    const mainFile = join(s.root, 'src/app.js');
    for (const command of [`echo x > ${mainFile}`, `echo x >${mainFile}`, `echo x >& ${mainFile}`, `printf x | tee ${mainFile}`, `cp src/app.js ${mainFile}`, `touch ${s.root}/made`,
      `python3 -c "open('${mainFile}','w').write('x')"`, `node -e "require('fs').writeFileSync('${mainFile}','x')"`,
      `ln -s ${mainFile} link && echo x > link`, `echo x > ${join(s.job, 'job.json')}`, `echo x > ${join(s.job, 'intake.md')}`, `echo x > ${join(s.worktree, '.git')}`,
      `rm ${mainFile}`, `mv ${mainFile} ${mainFile}.old`]) {
      const r = exec(s, command);
      assert.notEqual(r.status, 0, `${command}\n${r.stdout}${r.stderr}`);
    }
    assert.equal(readFileSync(mainFile, 'utf8'), 'x\n');
    assert.equal(existsSync(join(s.root, 'made')), false);
    assert.match(readFileSync(join(s.job, 'job.json'), 'utf8'), /"stage":"build"/);
    assert.match(readFileSync(join(s.worktree, '.git'), 'utf8'), /^gitdir: /);
    assert.equal(exec(s, 'cat src/app.js ../../src/app.js /etc/hosts > /dev/null && ls ../.. > /dev/null').status, 0);
  });

  test('a write outside the repository and the temp folders is denied (the default is deny, not "not main")', () => {
    const s = buildSetup();
    assert.notEqual(exec(s, `echo x > ${join(away, 'f.txt')}`).status, 0);
    assert.notEqual(exec(s, `python3 -c "open('${join(away, 'p.txt')}','w')"`).status, 0);
    assert.equal(existsSync(join(away, 'f.txt')) || existsSync(join(away, 'p.txt')), false);
  });

  test('a write in the worktree of another job is denied, even when that job runs in the same session', () => {
    const s = buildSetup();
    const target = join(s.other, 'src/app.js');
    for (const command of [`echo x > ${target}`, `python3 -c "open('${target}','w').write('x')"`, `cd ${s.other} && touch made`, `cp src/app.js ${s.other}/copy.js`]) {
      assert.notEqual(exec(s, command).status, 0, command);
    }
    assert.equal(readFileSync(target, 'utf8'), 'x\n');
    assert.equal(existsSync(join(s.other, 'made')) || existsSync(join(s.other, 'copy.js')), false);
    // the other job's own worker can write there
    assert.equal(exec(s, `echo y > ${target}`, s.second).status, 0);
  });

  test('child processes inherit the protection: a script saved in tmp, python, node and perl cannot write either', () => {
    const s = buildSetup();
    const mainFile = join(s.root, 'src/app.js');
    for (const command of [
      `printf '#!/bin/sh\\necho x > ${mainFile}\\n' > "$TMPDIR/s.sh" && sh "$TMPDIR/s.sh"`,
      `bash -c "python3 -c \\"open('${mainFile}','w')\\""`, `sh -c 'node -e "require(\\"fs\\").writeFileSync(\\"${mainFile}\\",\\"x\\")"'`,
      `perl -e "open(F,'>${mainFile}') or die"`, `(cd / && sh -c 'echo x > ${mainFile}')`, `nohup sh -c 'echo x > ${mainFile}' >/dev/null 2>&1`,
    ]) {
      assert.notEqual(exec(s, command).status, 0, command);
    }
    assert.equal(readFileSync(mainFile, 'utf8'), 'x\n');
  });

  test('a legitimate test run works: node --test in the worktree, writing a temp file', () => {
    const s = buildSetup();
    writeFileSync(join(s.worktree, 'tiny.test.js'), `const { test } = require('node:test');
const { writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
test('writes a temp file and a build output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-'));
  writeFileSync(join(dir, 'x'), 'x');
  rmSync(dir, { recursive: true });
  writeFileSync('out.txt', 'built');
});
`);
    const r = exec(s, 'node --test tiny.test.js');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(s.worktree, 'out.txt'), 'utf8'), 'built');
  });

  test('redirections to the standard streams and pipes still work inside the sandbox', () => {
    const s = buildSetup();
    const r = exec(s, 'echo to-stderr >&2; echo both 2>&1; echo piped | cat | tr a-z A-Z; (echo sub >&2) 2>&1 | cat; printf x | tee /dev/null > /dev/null; ls /nonexistent 2>/dev/null; echo done');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /to-stderr/);
    assert.match(r.stdout, /both\nPIPED\nsub\n.*done/s);
  });

  test('git read operations work in the sandbox; a commit does not (it goes through the engine)', () => {
    const s = buildSetup();
    writeFileSync(join(s.worktree, 'src/app.js'), 'changed\n');
    const reads = exec(s, 'git status --short && git diff --stat && git log --oneline -1 && git diff HEAD --name-only');
    assert.equal(reads.status, 0, reads.stderr);
    assert.match(reads.stdout, /src\/app\.js/);
    const before = git(s.root, 'rev-parse', 'HEAD');
    const commit = exec(s, 'git add -A && git commit -q -m "feat: x"');
    assert.notEqual(commit.status, 0);
    assert.equal(git(s.root, 'rev-parse', `factory/${ID}`), before, 'no commit landed on the job branch');
    assert.notEqual(exec(s, 'git config core.hooksPath /tmp/x').status, 0, 'the shared git config is read-only');
    assert.notEqual(exec(s, `echo '#!/bin/sh' > ${join(s.root, '.git/hooks/pre-push')}`).status, 0);
  });

  test('two workers of the same session, in parallel, each write only their own worktree', async () => {
    const s = buildSetup();
    const mine = (who) => `${who.worktree}/own.txt`;
    const theirs = (who) => `${(who === s ? s.second : s).worktree}/intruder.txt`;
    const runs = [];
    for (let i = 0; i < 3; i++) {
      for (const who of [s, s.second]) {
        runs.push(execAsync(s, `sleep 0.1; echo ${i} > ${mine(who)}.${i}; echo x > ${theirs(who)}`, who).then((r) => ({ who, r })));
      }
    }
    for (const { who, r } of await Promise.all(runs)) assert.notEqual(r.status, 0, 'the write into the other worktree failed');
    for (const who of [s, s.second]) for (let i = 0; i < 3; i++) assert.equal(existsSync(`${mine(who)}.${i}`), true);
    assert.equal(existsSync(join(s.worktree, 'intruder.txt')) || existsSync(join(s.second.worktree, 'intruder.txt')), false);
  });
});

// The engine's `job <id> publish`, outside the sandbox: commit, push without force, draft PR, protected tests.
describe('job <id> publish', () => {
  const GH = (state) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));
const [a, b] = args;
if (a === 'pr' && b === 'list') process.stdout.write(JSON.stringify(read().prs));
else if (a === 'pr' && b === 'create') {
  const s = read();
  s.prs.push({ number: 41, isCrossRepository: false, headRepositoryOwner: { login: 'bqsistemas' }, headRefName: args[args.indexOf('--head') + 1] });
  s.created.push(args);
  s.bodies.push(fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'));
  fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(s));
  process.stdout.write('https://github.com/o/r/pull/41\\n');
}
`;

  async function atBuild() {
    const t = jobSetup();
    t.issue(7, { title: 'Cart' });
    const id = ok(t, await t.job('new', '7'));
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    t.write(id, 'spec.md', '# Spec: Cart\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
    const state = join(t.dir, 'pr-state.json');
    writeFileSync(state, JSON.stringify({ prs: [], created: [], bodies: [] }));
    const gh = join(t.dir, 'gh-pr');
    writeFileSync(gh, GH(state));
    chmodSync(gh, 0o755);
    t.env.FACTORY_GH = gh;
    symlinkSync(join(repo, 'factory/lib'), join(t.root, 'factory/lib')); // the engine of the main checkout, as in this repository
    const job = t.json(id);
    const root = realpathSync(t.root);
    const transcript = join(t.dir, 'agent.jsonl');
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: `Job folder: ${join(root, 'factory/jobs', id)}\n` } })}\n`);
    return { t, id, worktree: job.worktree, transcript, env: { ...process.env, CLAUDE_PROJECT_DIR: root, FACTORY_ROOT: root }, prs: () => JSON.parse(readFileSync(state, 'utf8')) };
  }
  const remoteHas = (t, id) => spawnSync('git', ['ls-remote', '--heads', t.origin, `factory/${id}`], { encoding: 'utf8' }).stdout.trim();

  test('commits the worker\'s pending changes, pushes factory/<id> without force and opens the draft PR once', async () => {
    const s = await atBuild();
    writeFileSync(join(s.worktree, 'feature.js'), 'export const x = 1;\n');
    const res = await s.t.job(s.id, 'publish', 'feat(cart): add the feature');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /committed 1 file/);
    assert.match(res.stdout, /pushed factory\//);
    assert.match(res.stdout, /opened draft PR #41/);
    assert.match(remoteHas(s.t, s.id), new RegExp(`refs/heads/factory/${s.id}`));
    assert.equal(git(s.worktree, 'log', '-1', '--format=%s'), 'feat(cart): add the feature');
    const [args] = s.prs().created;
    assert.equal(s.prs().bodies[0], 'Refs #7', 'the engine convention: Refs, the engine closes the issue on merge');
    assert.deepEqual([args.includes('--draft'), args[args.indexOf('--head') + 1], args[args.indexOf('--base') + 1]], [true, `factory/${s.id}`, 'main']);
    // again: nothing to commit, the branch is pushed, the PR is found
    const again = await s.t.job(s.id, 'publish');
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /PR #41 already open/);
    assert.equal(s.prs().created.length, 1);
    assert.equal(git(s.worktree, 'log', '--oneline', 'origin/main..HEAD').split('\n').length, 1);
  });

  test('a sandboxed worker writes, the engine publishes: the whole path through the hook', { skip }, async () => {
    const s = await atBuild();
    const r = spawnSync('/bin/sh', ['-c', wrapped({ env: s.env }, 'echo "export const y = 2;" > made-in-sandbox.js && git status --short', s)], { cwd: s.worktree, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /made-in-sandbox\.js/);
    const call = decide({ tool_name: 'Bash', tool_input: { command: `factory/bin/job ${s.id} publish 'feat: from the sandbox'` }, cwd: s.worktree, agent_transcript_path: s.transcript }, s.env, { probe: true });
    assert.equal(call.allow, true, call.deny);
    assert.equal(call.updatedInput.command.includes(tool.kind), false, 'the engine runs outside the sandbox');
    const out = spawnSync('/bin/sh', ['-c', call.updatedInput.command], { cwd: s.worktree, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, FACTORY_GH: s.t.env.FACTORY_GH } });
    assert.equal(out.status, 0, out.stderr);
    assert.match(remoteHas(s.t, s.id), /refs\/heads\/factory\//);
    assert.equal(git(s.worktree, 'show', '--stat', '--format=%s', 'HEAD').split('\n')[0], 'feat: from the sandbox');
  });

  test('refuses protected tests, AI attribution, another stage and a hijacked .git pointer, and changes nothing', async () => {
    const s = await atBuild();
    const head = git(s.worktree, 'rev-parse', 'HEAD');
    mkdirSync(join(s.worktree, 'test'), { recursive: true });
    writeFileSync(join(s.worktree, 'test/route.test.js'), '// edited\n');
    const protectedRes = await s.t.job(s.id, 'publish', 'feat: x');
    assert.equal(protectedRes.status, 1);
    assert.match(protectedRes.stderr, /protected test changed \(test\/route\.test\.js\); nothing was committed/);
    assert.equal(git(s.worktree, 'rev-parse', 'HEAD'), head);
    assert.equal(git(s.worktree, 'diff', '--cached', '--name-only'), '', 'the staging was undone');
    rmSync(join(s.worktree, 'test'), { recursive: true });
    writeFileSync(join(s.worktree, 'a.js'), 'x\n');
    const attributed = await s.t.job(s.id, 'publish', 'feat: x\n\nCo-Authored-By: Someone <a@b.c>');
    assert.match(attributed.stderr, /AI attribution/);
    // a worker that rewrote the .git pointer to another repository is not followed by the engine
    const elsewhere = realpathSync(join(s.t.dir, 'origin.git'));
    const pointer = readFileSync(join(s.worktree, '.git'), 'utf8');
    writeFileSync(join(s.worktree, '.git'), `gitdir: ${elsewhere}\n`);
    const hijacked = await s.t.job(s.id, 'publish', 'feat: x');
    assert.equal(hijacked.status, 1);
    assert.match(hijacked.stderr, /not a worktree of/);
    writeFileSync(join(s.worktree, '.git'), pointer);
    assert.equal(remoteHas(s.t, s.id), '', 'nothing was pushed');
    // only at build
    const job = s.t.json(s.id);
    job.stage = 'gate';
    s.t.write(s.id, 'job.json', JSON.stringify(job));
    assert.match((await s.t.job(s.id, 'publish')).stderr, /is at gate, not build/);
  });
});
