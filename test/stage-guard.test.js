// factory/bin/stage-guard: the job worker's one PreToolUse hook. It reads the real stage from the job's job.json (the job
// folder comes from the agent's transcript, like ensure-output) and applies that stage's policy: intake and spec write only
// their own output and read with a read-only shell; build is the builder's guard; every other stage is idle; no job context
// fails closed for writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { shellQuote, planOf, probe } from '../factory/lib/sandbox.js';
import { isolationPolicy } from '../factory/lib/isolation.js';

import { decide } from '../factory/lib/stage-guard.js';
import { GIT_ENV, ID, buildSetup, git, setup } from './helpers/guard-job.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/stage-guard');

for (const [stage, output, other] of [['intake', 'intake.md', 'spec.md'], ['spec', 'spec.md', 'intake.md']]) {
  test(`${stage}: only its own output may be written, in the job folder of the main checkout`, () => {
    const { call, job, root } = setup(stage);
    assert.equal(call('Write', { file_path: join(job, output) }).allow, true);
    assert.equal(call('Write', { file_path: `factory/jobs/${ID}/${output}` }).allow, true, 'a relative path resolves against the main checkout');
    assert.equal(call('Edit', { file_path: join(job, output) }).allow, true);
    assert.equal(call('MultiEdit', { file_path: join(job, output) }).allow, true);
    for (const target of [join(root, 'src/app.js'), join(job, other), join(job, 'build.md'), join(job, 'job.json'), join(job, 'plan.md'),
      join(root, 'factory/jobs', ID, 'round-1', output), join(root, 'factory/jobs/002-other', output), join(root, 'README.md')]) {
      const v = call('Write', { file_path: target });
      assert.match(v.deny ?? '', new RegExp(`^stage-guard: .*${stage}`), target);
    }
    assert.match(call('NotebookEdit', { notebook_path: join(job, output) }).deny, new RegExp(stage));
    assert.ok(call('Write', { file_path: `/x/../` }).deny, 'a path with .. is never accepted');
    assert.ok(call('Write', {}).deny, 'no path, no write');
  });

  test(`${stage}: a symlink in the way of the output is refused`, () => {
    const { call, job, root } = setup(stage);
    symlinkSync(join(root, 'src/app.js'), join(job, output));
    assert.match(call('Write', { file_path: join(job, output) }).deny, /symlink/);
  });

  test(`${stage}: the shell only reads`, () => {
    const { call } = setup(stage);
    assert.equal(call('Bash', { command: 'git grep -n export -- src | head' }).allow, true);
    assert.equal(call('Bash', { command: 'rg -n foo src' }).allow, true);
    for (const command of ['echo x > src/app.js', 'npm test', 'git commit -am x', 'sed -i s/a/b/ src/app.js', 'rm -rf src']) {
      assert.match(call('Bash', { command }).deny, /read-only-bash/, command);
    }
  });
}

test('build: the edit family is the builder protect-tests decision', () => {
  const { call, worktree, root, job } = setup('build');
  assert.equal(call('Write', { file_path: join(worktree, 'src/app.js') }).allow, true);
  assert.match(call('Write', { file_path: join(worktree, 'test/protected.test.js') }).deny, /protected test/);
  assert.match(call('Write', { file_path: join(root, 'src/app.js') }).deny, /main checkout is read-only/);
  assert.equal(call('Write', { file_path: join(job, 'build.md') }).allow, true);
  assert.equal(call('Write', { file_path: join(job, 'plan.md') }).allow, true);
  assert.ok(call('Write', { file_path: join(job, 'job.json') }).deny);
});

test('build: Bash is the builder guard-tests decision (no full suite, other commands run)', () => {
  const { call, worktree } = setup('build');
  assert.equal(call('Bash', { command: 'git commit -am x && echo done' }, { cwd: worktree }).allow, true);
  assert.match(call('Bash', { command: 'npm test' }, { cwd: worktree }).deny, /guard-tests/);
});

test('an idle stage denies the edit family and allows only a read-only shell', () => {
  for (const stage of ['gate', 'review', 'approve', 'needs-info', 'parked', 'merged']) {
    const { call, job } = setup(stage);
    assert.match(call('Write', { file_path: join(job, 'intake.md') }).deny, new RegExp(`${stage}`), stage);
    assert.ok(call('Edit', { file_path: join(job, 'build.md') }).deny, stage);
    assert.equal(call('Bash', { command: 'git log --oneline -3' }).allow, true, stage);
    assert.ok(call('Bash', { command: 'git commit -am x' }).deny, stage);
  }
});

test('no job context fails closed for writes and non-read-only shells, and reads stay allowed', () => {
  const { root, job, transcript, env } = setup('intake');
  const bare = (tool_name, tool_input, extra = {}) => decide({ tool_name, tool_input, cwd: root, ...extra }, env);
  assert.match(bare('Write', { file_path: join(job, 'intake.md') }).deny, /no job context/);
  assert.ok(bare('Edit', { file_path: join(root, 'src/app.js') }).deny);
  assert.ok(bare('Bash', { command: 'echo x > a' }).deny);
  assert.equal(bare('Bash', { command: 'git grep foo' }).allow, true);
  // a transcript that names no job
  const none = join(root, 'none.jsonl');
  writeFileSync(none, `${JSON.stringify({ type: 'user', message: { content: 'hello' } })}\n`);
  assert.ok(bare('Write', { file_path: join(job, 'intake.md') }, { agent_transcript_path: none }).deny);
  assert.equal(bare('Write', { file_path: join(job, 'intake.md') }, { agent_transcript_path: transcript }).allow, true);
});

test('an unreadable or invalid job.json fails closed', () => {
  for (const jobJson of ['{ not json', 'null', JSON.stringify({ id: ID }), JSON.stringify({ id: ID, stage: 7 })]) {
    const { call, job } = setup('intake', { jobJson });
    assert.match(call('Write', { file_path: join(job, 'intake.md') }).deny, /job\.json|job context/, jobJson);
    assert.ok(call('Bash', { command: 'npm test' }).deny, jobJson);
    assert.equal(call('Bash', { command: 'git grep a' }).allow, true, jobJson);
  }
});

test('other tools are not this hook\'s business', () => {
  const { call } = setup('intake');
  assert.equal(call('Read', { file_path: '/etc/hosts' }).allow, true);
  assert.equal(call('Grep', { pattern: 'x' }).allow, true);
});

test('the hook binary exits 2 with the reason on stderr, 0 when allowed, and fails closed on bad input', () => {
  const { root, job, transcript } = setup('spec');
  const run = (input) => spawnSync('sh', [hook], { cwd: root, input, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, FACTORY_ROOT: root, CLAUDE_PROJECT_DIR: root } });
  const base = { cwd: root, agent_transcript_path: transcript };
  const ok = run(JSON.stringify({ ...base, tool_name: 'Write', tool_input: { file_path: join(job, 'spec.md') } }));
  assert.equal(ok.status, 0, ok.stderr);
  const bad = run(JSON.stringify({ ...base, tool_name: 'Write', tool_input: { file_path: join(root, 'src/app.js') } }));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /stage-guard: .*spec/);
  const junk = run('not json');
  assert.equal(junk.status, 2);
  assert.match(junk.stderr, /stage-guard/);
});

test('the agent transcript is found from the session transcript and the agent id when the input has no agent path', () => {
  const { root, job, transcript, env } = setup('intake');
  const session = join(root, 'session.jsonl');
  const subagents = join(root, 'session', 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, 'agent-abc123.jsonl'), readFileSync(transcript, 'utf8'));
  const input = { tool_name: 'Write', tool_input: { file_path: join(job, 'intake.md') }, cwd: root, transcript_path: session };
  assert.equal(decide({ ...input, agent_id: 'abc123' }, env).allow, true);
  assert.match(decide(input, env).deny, /no job context/, 'the main session transcript never names a job');
  assert.match(decide({ ...input, agent_id: '../x' }, env).deny, /no job context/);
});

test('a relative path means the session cwd: from a worktree it is another file, from the main checkout it is the output', () => {
  const { call, worktree, root } = setup('intake');
  const rel = `factory/jobs/${ID}/intake.md`;
  assert.equal(call('Write', { file_path: rel }, { cwd: root }).allow, true);
  assert.match(call('Write', { file_path: rel }, { cwd: worktree }).deny, /intake stage/);
  assert.equal(call('Write', { file_path: 'intake.md' }, { cwd: join(root, 'factory/jobs', ID) }).allow, true, 'the job folder as cwd names the output');
  assert.match(call('Write', { file_path: rel }, { cwd: undefined }).deny, /needs the session cwd/);
  assert.match(call('Write', { file_path: rel }, { cwd: 'relative/dir' }).deny, /needs the session cwd/);
  assert.match(call('Write', { file_path: rel }, { cwd: join(root, 'nope') }).deny, /needs the session cwd/);
});

test('an output with a second hard link is refused', () => {
  const { call, job, root } = setup('spec');
  writeFileSync(join(job, 'spec.md'), '# Spec: x\n');
  assert.equal(call('Write', { file_path: join(job, 'spec.md') }).allow, true);
  linkSync(join(job, 'spec.md'), join(root, 'src/alias.js'));
  assert.match(call('Write', { file_path: join(job, 'spec.md') }).deny, /hard link/);
});

test('a symlinked factory/jobs is refused', () => {
  const { call, root, job } = setup('intake');
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  renameSync(join(root, 'factory/jobs'), join(elsewhere, 'jobs'));
  symlinkSync(join(elsewhere, 'jobs'), join(root, 'factory/jobs'));
  assert.match(call('Write', { file_path: join(job, 'intake.md') }).deny, /symlink/);
});

for (const stage of ['intake', 'spec']) {
  test(`${stage}: a shell redirection onto the output is refused`, () => {
    const { call } = setup(stage);
    assert.match(call('Bash', { command: `echo x > factory/jobs/${ID}/${stage}.md` }).deny, /read-only-bash/);
    assert.match(call('Bash', { command: `echo x > ${stage}.md` }).deny, /read-only-bash/);
  });
}

test('a MultiEdit with a missing or odd tool_input is refused in the worker stages', () => {
  for (const stage of ['intake', 'spec']) {
    const { call, job } = setup(stage);
    for (const tool_input of [undefined, null, {}, { file_path: 42 }, { file_path: '' }, { file_path: ['a'] }, 'text']) {
      assert.ok(call('MultiEdit', tool_input).deny, `${stage} ${JSON.stringify(tool_input)}`);
    }
    assert.equal(call('MultiEdit', { file_path: join(job, `${stage}.md`) }).allow, true);
  }
});

test('build from a related-repo worktree: the hook cwd is not the main checkout, CLAUDE_PROJECT_DIR is', () => {
  const { root, transcript, job } = setup('build', { jobJson: JSON.stringify({ id: ID, stage: 'build', repos: [{ name: 'api', main: false, merged: false }] }) });
  const api = realpathSync(tempDir('stage-guard-api-'));
  git(api, 'init', '-q', '-b', 'main');
  writeFileSync(join(api, 'a.js'), 'x\n');
  git(api, 'add', '.');
  git(api, 'commit', '-q', '-m', 'init');
  const wt = join(root, '.worktrees/repos/api', ID);
  mkdirSync(join(root, '.worktrees/repos/api'), { recursive: true });
  git(api, 'worktree', 'add', '-q', wt, '-b', `factory/${ID}`, 'HEAD');
  const run = (input) => spawnSync('sh', [hook], { cwd: wt, input: JSON.stringify({ ...input, cwd: wt, agent_transcript_path: transcript }), encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, FACTORY_ROOT: undefined, CLAUDE_PROJECT_DIR: root } });
  const edit = run({ tool_name: 'Write', tool_input: { file_path: join(wt, 'a.js') } });
  assert.equal(edit.status, 0, edit.stderr);
  assert.equal(run({ tool_name: 'Write', tool_input: { file_path: join(root, 'src/app.js') } }).status, 2);
  assert.equal(run({ tool_name: 'Write', tool_input: { file_path: join(job, 'build.md') } }).status, 0);
});

// --- build isolation ------------------------------------------------------------------------------------------------------
test('build: an edit is allowed only in this job\'s worktree and its own build.md and plan.md', () => {
  const { call, worktree, other, outside, root, job } = buildSetup();
  assert.equal(call('Write', { file_path: join(worktree, 'src/app.js') }).allow, true);
  assert.equal(call('Write', { file_path: 'src/new.js' }, { cwd: worktree }).allow, true, 'a relative path from the worktree');
  assert.equal(call('Write', { file_path: join(job, 'build.md') }).allow, true);
  assert.equal(call('Write', { file_path: join(job, 'plan.md') }).allow, true);
  for (const target of [join(other, 'src/app.js'), join(outside, 'x.txt'), join(root, 'factory/jobs/002-other/build.md'),
    join(root, 'src/app.js'), join(worktree, '..', '002-other', 'src/app.js'), join(tmpdir(), 'stage-guard-edit-outside.txt')]) {
    assert.match(call('Write', { file_path: target }).deny ?? '', /stage-guard|protected|read-only/, target);
  }
  assert.match(call('Edit', { file_path: join(other, 'src/app.js') }).deny, /stage-guard: the build stage writes only in this job's worktree/);
  assert.ok(call('Write', { file_path: 'x.js' }, { cwd: undefined }).deny);
});

test('build: the edit family never writes the git metadata of an authorized worktree, file or folder', () => {
  const { call, worktree } = buildSetup();
  for (const target of [join(worktree, '.git'), join(worktree, '.git/hooks/pre-commit'), join(worktree, '.git/config'), join(worktree, 'sub/../.git')]) {
    assert.match(call('Write', { file_path: target }).deny ?? '', /git metadata of a worktree/, target);
  }
  assert.equal(call('Write', { file_path: join(worktree, '.gitignore') }).allow, true);
  assert.equal(call('Write', { file_path: join(worktree, 'src/.github/x.yml') }).allow, true);
});

test('the worker\'s tools are only ones this hook covers: no shell-capable tool beyond Bash without a guard', () => {
  const worker = JSON.parse(readFileSync(join(repo, 'factory/templates/agents.json'), 'utf8')).worker;
  const tools = worker.tools.split(',').map((t) => t.trim());
  // Read, Grep, Glob and TodoWrite write nothing and run nothing; Edit and Write are path-guarded; Bash is sandboxed at build.
  const covered = new Set(['Read', 'Grep', 'Glob', 'TodoWrite', 'Bash', 'Edit', 'Write']);
  assert.deepEqual(tools.filter((t) => !covered.has(t)), [], 'a new tool needs a stage-guard decision before it is listed here and in agents.json');
  assert.ok(tools.includes('Bash'));
});


// --- build shell: the OS sandbox ---------------------------------------------------------------------------------------
const bashAt = (s, command, cwd = s.worktree, opts = s.opts) => decide({ tool_name: 'Bash', tool_input: { command, description: 'd', timeout: 5000 }, cwd, agent_transcript_path: s.transcript }, s.env, opts);

test('build Bash is rewritten into the sandbox wrapper, the original command byte for byte, and the rest of the input is kept', () => {
  const s = buildSetup();
  for (const command of ['git status', `echo 'a"b' "c\\d" $(x) \`y\` ; echo it's`, '-x', 'printf "%s\n" héllo\nline2']) {
    const v = bashAt(s, command);
    assert.equal(v.allow, true, command);
    assert.deepEqual(Object.keys(v.updatedInput), ['command', 'description', 'timeout']);
    assert.equal(v.updatedInput.description, 'd');
    assert.ok(v.updatedInput.command.startsWith("/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny file-write*)"));
    assert.ok(v.updatedInput.command.endsWith(` /bin/bash -c ${shellQuote(command)}`), command);
    assert.equal(v.permissionDecision, undefined, 'no permissionDecision: the user permission rules still apply');
  }
});

test('build Bash: the profile is the job\'s policy: its worktree, build.md and plan.md, tmp; no git dir, no home cache, nothing of another job', () => {
  const s = buildSetup();
  const profile = bashAt(s, 'true').updatedInput.command;
  const real = realpathSync;
  assert.ok(profile.includes(`(deny file-write* (subpath "${real(s.root)}"))`), 'the main checkout is denied even inside a temp folder');
  const allowed = profile.slice(profile.indexOf(`(deny file-write* (subpath "${real(s.root)}"))`));
  assert.ok(allowed.includes(`(subpath "${real(s.worktree)}")`));
  assert.ok(allowed.includes(`(literal "${join(real(s.root), 'factory/jobs', ID, 'build.md')}")`));
  assert.ok(allowed.includes(`(literal "${join(real(s.root), 'factory/jobs', ID, 'plan.md')}")`));
  assert.ok(allowed.includes(`(deny file-write* (literal "${join(real(s.worktree), '.git')}"))`), 'the worktree .git pointer is read-only');
  assert.equal(profile.includes(join(real(s.root), '.git')), false, 'no write on the shared git metadata');
  assert.equal(profile.includes(real(s.other)), false);
  assert.equal(/\.npm|\.cache|Library\/Caches/.test(profile), false, 'no implicit home cache');
});

test('build Bash: the config authorizes caches expressly, and only absolute or ~/ paths', () => {
  const s = buildSetup();
  const cache = realpathSync(tempDir('stage-guard-cache-'));
  writeFileSync(join(s.root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', sandbox: { writable: [cache, 'relative/dir', '/'] }, protected_tests: [], checks: { suite_commands: ['npm test'] } }));
  const profile = bashAt(s, 'true').updatedInput.command;
  assert.ok(profile.includes(`(subpath "${cache}")`));
  assert.equal(profile.includes('relative/dir'), false);
  assert.equal(profile.includes('(subpath "/")'), false);
});

test('build Bash: cwd outside the worktree and the full suite are still denied; no sandbox, or one that does not work, means no shell and no way to turn it off', () => {
  const s = buildSetup();
  assert.match(bashAt(s, 'git status', s.other).deny, /another job's worktree or a folder of worktrees/);
  assert.match(bashAt(s, 'git status', s.outside).deny, /which is not in it/);
  assert.match(bashAt(s, 'git status', join(s.root, 'nope')).deny, /session cwd/);
  assert.match(bashAt(s, 'npm test').deny, /guard-tests/);
  for (const [platform, tool] of [['win32', { reason: 'no OS sandbox is available on win32' }], ['darwin', { reason: '/usr/bin/sandbox-exec is not installed' }], ['linux', { reason: 'bwrap (bubblewrap) is not installed' }]]) {
    const v = bashAt(s, 'git status', s.worktree, { platform, tool, probe: false });
    assert.match(v.deny, /must run in an OS sandbox and cannot/, platform);
    assert.match(v.deny, new RegExp(tool.reason.replace(/[()/.]/g, '\\$&')), platform);
    assert.equal(v.updatedInput, undefined);
  }
  writeFileSync(join(s.root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', sandbox: 'off', protected_tests: [], checks: { suite_commands: ['npm test'] } }));
  const off = bashAt(s, 'git status', s.worktree, { platform: 'win32', tool: { reason: 'none' }, probe: false });
  assert.match(off.deny, /must run in an OS sandbox/, '"off" in the config is not an opt-out');
  // A sandbox tool that cannot run a command (as when it is nested inside another sandbox) fails the probe.
  const broken = bashAt(s, 'git status', s.worktree, { platform: 'darwin', tool: { kind: 'sandbox-exec', path: '/usr/bin/false' } });
  assert.match(broken.deny, /must run in an OS sandbox and cannot \(the sandbox probe could not run a command/);
  // One that runs but does not block writes fails it too.
  const open = bashAt(s, 'git status', s.worktree, { platform: 'darwin', tool: { kind: 'sandbox-exec', path: join(s.root, 'fake-sandbox') } });
  assert.match(open.deny, /must run in an OS sandbox and cannot/);
});


// --- build shell: the harness chooses the execution directory --------------------------------------------------------------
// In Claude Code the job worker is a background subagent: its shell starts in the MAIN checkout. The guard resolves the job's
// authorized worktree and runs the command there, inside the sandbox, instead of asking the worker to be there already.
const linuxOpts = (s) => ({ ...s.opts, platform: 'linux', tool: { kind: 'bwrap', path: '/usr/bin/bwrap' } });

/** A build job of two repositories: the primary and `api`, with the worktree of each. */
function multiSetup(building) {
  const s = buildSetup();
  const apiWt = join(s.root, '.worktrees/repos/api', ID);
  mkdirSync(apiWt, { recursive: true });
  const job = { id: ID, stage: 'build', repos: [{ name: 'web', main: true }, { name: 'api', main: false, merged: false }], ...(building ? { building: { repo: building, at: 'now' } } : {}) };
  writeFileSync(join(s.job, 'job.json'), JSON.stringify(job));
  return { ...s, apiWt };
}

test('build Bash from the MAIN checkout runs in the job worktree, inside the sandbox (macOS wrapper)', () => {
  const s = buildSetup();
  const v = bashAt(s, 'cd .. && git status', s.root);
  assert.equal(v.allow, true, v.deny);
  const wt = realpathSync(s.worktree);
  assert.ok(v.updatedInput.command.startsWith(`(cd ${shellQuote(wt)} && /usr/bin/sandbox-exec -p `), v.updatedInput.command.slice(0, 120));
  assert.ok(v.updatedInput.command.endsWith(` /bin/bash -c ${shellQuote('cd .. && git status')})`));
  assert.ok(v.updatedInput.command.includes(`(deny file-write* (subpath "${realpathSync(s.root)}"))`), 'the main checkout stays denied');
});

test('build Bash from the MAIN checkout runs in the job worktree, inside the sandbox (Linux wrapper)', () => {
  const s = buildSetup();
  const v = bashAt(s, 'git status', s.root, linuxOpts(s));
  assert.equal(v.allow, true, v.deny);
  const wt = realpathSync(s.worktree);
  assert.ok(v.updatedInput.command.startsWith('/usr/bin/bwrap '));
  assert.ok(v.updatedInput.command.includes(`'--chdir' '${wt}' /bin/bash -c`), 'bwrap starts in the worktree');
});

test('build Bash: a cwd already in an authorized worktree is kept as is (also a subfolder), on both platforms', () => {
  const s = buildSetup();
  const sub = join(s.worktree, 'src');
  const mac = bashAt(s, 'ls', sub).updatedInput.command;
  assert.ok(mac.startsWith('/usr/bin/sandbox-exec'), 'no cd added');
  const linux = bashAt(s, 'ls', sub, linuxOpts(s)).updatedInput.command;
  assert.ok(linux.includes(`'--chdir' '${realpathSync(sub)}'`));
});

test('build Bash: a multi-repo job runs in the ACTIVE repository, never redirected to the primary one', () => {
  const s = multiSetup('api');
  const mac = bashAt(s, 'make', s.root).updatedInput.command;
  assert.ok(mac.startsWith(`(cd ${shellQuote(realpathSync(s.apiWt))} && `), mac.slice(0, 100));
  const linux = bashAt(s, 'make', s.root, linuxOpts(s)).updatedInput.command;
  assert.ok(linux.includes(`'--chdir' '${realpathSync(s.apiWt)}'`));
  const primary = multiSetup('WEB');
  assert.ok(bashAt(primary, 'make', primary.root).updatedInput.command.startsWith(`(cd ${shellQuote(realpathSync(primary.worktree))} && `), 'the active repo may be the primary one');
  // a cwd already in the other repository's worktree is preserved even if another repo is the active one
  assert.ok(bashAt(s, 'make', s.worktree).updatedInput.command.startsWith('/usr/bin/sandbox-exec'));
});

test('build Bash: when the worktree cannot be determined the call is denied, never run in the main checkout or unsandboxed', () => {
  const none = multiSetup(undefined);
  assert.match(bashAt(none, 'make', none.root).deny, /active repository.*building/s, 'two repos and none active');
  const nope = multiSetup('nope');
  assert.match(bashAt(nope, 'make', nope.root).deny, /active repository/, 'a repository that is not the job\'s');
  const merged = multiSetup('api');
  writeFileSync(join(merged.job, 'job.json'), JSON.stringify({ id: ID, stage: 'build', repos: [{ name: 'web', main: true }, { name: 'api', merged: true }], building: { repo: 'api' } }));
  assert.equal(bashAt(merged, 'make', merged.root).allow, true, 'a stale building naming a merged repo, with one live repo left: that one');
  assert.ok(bashAt(merged, 'make', merged.root).updatedInput.command.startsWith(`(cd ${shellQuote(realpathSync(merged.worktree))} && `));
  const staleMany = multiSetup('api');
  writeFileSync(join(staleMany.job, 'job.json'), JSON.stringify({ id: ID, stage: 'build', repos: [{ name: 'web', main: true }, { name: 'api', merged: true }, { name: 'db' }], building: { repo: 'api' } }));
  mkdirSync(join(staleMany.root, '.worktrees/repos/db', ID), { recursive: true });
  assert.match(bashAt(staleMany, 'make', staleMany.root).deny, /no valid active repository; run `job .* building <name>`/, 'several live repos: the worker must name one');
  const foreign = multiSetup('api');
  writeFileSync(join(foreign.job, 'job.json'), JSON.stringify({ id: ID, stage: 'build', repos: [{ name: 'web', main: true }], building: { repo: 'ghost' } }));
  assert.match(bashAt(foreign, 'make', foreign.root).deny, /no valid active repository/, 'a repo that was never the job\'s is not merged: deny');
  const gone = buildSetup();
  rmSync(gone.worktree, { recursive: true, force: true });
  assert.match(bashAt(gone, 'git status', gone.root).deny, /worktree.*does not exist|missing/);
  const s = buildSetup();
  for (const cwd of [null, 'relative/dir', join(s.root, 'nope')]) assert.match(bashAt(s, 'ls', cwd).deny, /session cwd/, String(cwd));
  assert.match(bashAt(s, 'ls', s.outside).deny, /which is not in it/, 'a cwd outside the main checkout is not redirected');
  assert.match(bashAt(s, 'ls', s.other).deny, /another job's worktree or a folder of worktrees/, 'another job\'s worktree is not redirected');
  assert.match(bashAt(s, 'ls', join(s.root, '.worktrees')).deny, /the worktrees folder itself/, 'the folder of worktrees is not a worktree');
  const noJob = s.call('Bash', { command: 'ls' }, { agent_transcript_path: undefined });
  assert.ok(noJob.deny || noJob.updatedInput === undefined, 'no job context never gets a sandboxed shell');
});

test('build Bash: the other guards use the EFFECTIVE directory, and the engine calls still work from the main checkout', () => {
  const s = buildSetup();
  assert.match(bashAt(s, 'npm test', s.root).deny, /guard-tests/);
  mkdirSync(join(s.root, 'factory/lib'), { recursive: true });
  writeFileSync(join(s.root, 'factory/lib/job.js'), '// engine\n');
  const call = bashAt(s, `factory/bin/job ${ID} publish`, s.root);
  assert.match(call.updatedInput.command, /^FACTORY_ROOT=/);
  const multi = multiSetup(undefined);
  mkdirSync(join(multi.root, 'factory/lib'), { recursive: true });
  writeFileSync(join(multi.root, 'factory/lib/job.js'), '// engine\n');
  assert.match(bashAt(multi, `factory/bin/job ${ID} building api`, multi.root).updatedInput.command, /^FACTORY_ROOT=.* building api$/, 'the worker can name the active repo before it has one');
});

test('the sandbox probe runs in the effective directory, so it exercises the cd it authorizes', () => {
  const s = buildSetup();
  const rec = join(tempDir('stage-guard-probe-'), 'pwd.txt');
  const script = join(dirname(rec), 'fake-sandbox');
  writeFileSync(script, `#!/bin/sh\npwd > ${shellQuote(rec)}\nexit 1\n`, { mode: 0o755 });
  const v = bashAt(s, 'ls', s.root, { platform: 'darwin', tool: { kind: 'sandbox-exec', path: script } });
  assert.match(v.deny, /must run in an OS sandbox and cannot/);
  assert.equal(readFileSync(rec, 'utf8').trim(), realpathSync(s.worktree));
});

test('the sandbox probe fails closed when the effective directory does not exist', () => {
  const s = buildSetup();
  const plan = planOf(isolationPolicy({ root: s.root, config: {} }, { id: ID, stage: 'build' }), s.root, 'darwin');
  const v = probe(plan, join(s.root, 'no-such-dir'), { kind: 'sandbox-exec', path: '/usr/bin/true' });
  assert.match(v.reason, /does not exist/);
});

test('build Bash: a missing sandbox still means no shell when the cwd is the main checkout', () => {
  const s = buildSetup();
  const v = bashAt(s, 'ls', s.root, { platform: 'linux', tool: { reason: 'bwrap (bubblewrap) is not installed' }, probe: false });
  assert.match(v.deny, /must run in an OS sandbox and cannot/);
});

test('the engine publish call of THIS job runs outside the sandbox, as the main checkout\'s own engine; nothing else does', () => {
  const s = buildSetup();
  mkdirSync(join(s.root, 'factory/lib'), { recursive: true });
  writeFileSync(join(s.root, 'factory/lib/job.js'), '// engine\n');
  const entry = join(s.root, 'factory/lib/job.js');
  for (const command of [`factory/bin/job ${ID} publish`, `"$CLAUDE_PROJECT_DIR"/factory/bin/job ${ID} publish 'feat(x): add it; not $(a)'`, `factory/bin/job ${ID} building api`]) {
    const v = bashAt(s, command);
    assert.equal(v.allow, true, command);
    assert.match(v.updatedInput.command, new RegExp(`^FACTORY_ROOT='${s.root}' '[^']*node[^']*' '${entry}' ${ID} (publish|building)`), command);
    assert.equal(v.updatedInput.command.includes('sandbox-exec'), false, command);
  }
  // The installed spelling is pinned to the installed engine too: its folder from EMINZO_ENGINE, or the call is refused.
  const engine = join(s.root, 'installed-engine');
  mkdirSync(join(engine, 'lib'), { recursive: true });
  writeFileSync(join(engine, 'lib/job.js'), '// installed engine\n');
  process.env.EMINZO_ENGINE = engine;
  try {
    const installed = bashAt(s, `eminzo job ${ID} publish 'feat: x'`);
    assert.match(installed.updatedInput.command, new RegExp(`^FACTORY_ROOT='${s.root}' EMINZO_ENGINE='${engine}' '[^']*' '${join(engine, 'lib/job.js')}' ${ID} publish 'feat: x'$`));
    rmSync(join(engine, 'lib/job.js'));
    rmSync(entry);
    assert.match(bashAt(s, `eminzo job ${ID} publish`).deny, /cannot be resolved/);
  } finally {
    delete process.env.EMINZO_ENGINE;
  }
  writeFileSync(entry, '// engine\n');
  // Any other spelling, another job, or shell syntax is an ordinary command: wrapped.
  for (const command of [`factory/bin/job 002-other publish`, `factory/bin/job ${ID} publish; touch x`, `factory/bin/job ${ID} publish && ls`, `factory/bin/job ${ID} publish $(id)`,
    `factory/bin/job ${ID} publish "m"`, `factory/bin/job ${ID} publish 'a'b'`, `./factory/bin/job ${ID} publish`, `factory/bin/job ${ID} to gate`, `cd x && factory/bin/job ${ID} publish`,
    `factory/bin/job ${ID} publish | cat`, `factory/bin/job ${ID} building a;b`, `factory/bin/job ${ID} building ..`, `factory/bin/job ${ID} building -x`, `factory/bin/job ${ID} building a.b`, `factory/bin/job ${ID} building a/b`, `eminzo job ${ID} publish\nls`.replace('\\n', '\n'), `PATH=. factory/bin/job ${ID} publish`]) {
    assert.ok(bashAt(s, command).updatedInput.command.startsWith('/usr/bin/sandbox-exec'), command);
  }
  rmSync(entry);
  assert.match(bashAt(s, `factory/bin/job ${ID} publish`).deny, /cannot be resolved/);
});

test('the Linux wrapper binds the root read-only, then what the job may write, and runs the original command', () => {
  const s = buildSetup();
  const v = bashAt(s, 'echo "$HOME"', s.worktree, { ...s.opts, platform: 'linux', tool: { kind: 'bwrap', path: '/usr/bin/bwrap' } });
  const command = v.updatedInput.command;
  assert.ok(command.startsWith("/usr/bin/bwrap '--ro-bind' '/' '/' '--dev' '/dev' '--proc' '/proc'"));
  assert.ok(command.includes(`'--bind' '${realpathSync(s.worktree)}' '${realpathSync(s.worktree)}'`));
  assert.ok(command.includes(`'--ro-bind' '${realpathSync(s.root)}' '${realpathSync(s.root)}'`), 'the main checkout is read-only');
  assert.ok(command.indexOf(`'--ro-bind' '${realpathSync(s.root)}'`) < command.indexOf(`'--bind' '${realpathSync(s.worktree)}'`), 'the worktree is bound after it');
  assert.ok(command.includes(`'--ro-bind' '${join(realpathSync(s.worktree), '.git')}'`));
  assert.ok(command.includes("'--share-net' '--die-with-parent' '--new-session' '--chdir'"));
  assert.ok(command.endsWith(` /bin/bash -c ${shellQuote('echo "$HOME"')}`));
});

test('the hook binary prints updatedInput as JSON and leaves the decision to the permission rules', { skip: !(process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')) && 'needs macOS sandbox-exec' }, () => {
  const s = buildSetup();
  const input = { tool_name: 'Bash', tool_input: { command: 'echo hi', timeout: 100 }, cwd: s.worktree, agent_transcript_path: s.transcript };
  const r = spawnSync('sh', [hook], { cwd: s.root, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...GIT_ENV, FACTORY_ROOT: s.root, CLAUDE_PROJECT_DIR: s.root } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, undefined);
  assert.equal(out.hookSpecificOutput.updatedInput.timeout, 100);
  assert.match(out.hookSpecificOutput.updatedInput.command, /^\/usr\/bin\/sandbox-exec /);
});
