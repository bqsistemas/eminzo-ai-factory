// factory/bin/stage-guard: the job worker's one PreToolUse hook. It reads the real stage from the job's job.json (the job
// folder comes from the agent's transcript, like ensure-output) and applies that stage's policy: intake and spec write only
// their own output and read with a read-only shell; build is the builder's guard; every other stage is idle; no job context
// fails closed for writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decide } from '../factory/lib/stage-guard.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/stage-guard');
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ID = '001-add-export';

/** A main checkout with one job at `stage`, its worktree, a protected test, and the agent transcript naming the job. */
function setup(stage = 'intake', { jobJson } = {}) {
  const root = realpathSync(tempDir('stage-guard-'));
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: ['test/protected.test.js'], checks: { suite_commands: ['npm test'] } }));
  git(root, 'init', '-q', '-b', 'main');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/app.js'), 'x\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'HEAD');
  writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), jobJson ?? JSON.stringify({ id: ID, stage }));
  const transcript = join(root, 'agent.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: `Stage: ${stage}\nJob folder: ${join(root, 'factory/jobs', ID)}\n` } })}\n`);
  process.env.FACTORY_ROOT = root;
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  const call = (tool_name, tool_input, extra = {}) => decide({ tool_name, tool_input, cwd: root, agent_transcript_path: transcript, ...extra }, env);
  return { root, worktree, transcript, call, env, job: join(root, 'factory/jobs', ID) };
}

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
  assert.equal(call('Bash', { command: 'echo x > src/app.js' }, { cwd: worktree }).allow, true);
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
