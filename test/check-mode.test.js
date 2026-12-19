// E1: scoped checks. The manual nudge passes FACTORY_CHECK_MODE (focused|full) and FACTORY_CHANGED_FILES to
// factory/checks.sh; `--full`, the gate and the merge always run full. Every nudge runs the checks: nothing
// is remembered or counted between calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');
const ID = '007-scoped';
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x',
};

// Records every run in $OUT: the mode, whether the variable was set, and a copy of the changed-files list.
const RECORDING = `#!/bin/sh
echo "\${FACTORY_CHECK_MODE:-unset}" >> "$OUT/modes"
if [ -n "$FACTORY_CHANGED_FILES" ]; then cp "$FACTORY_CHANGED_FILES" "$OUT/changed"; else echo none > "$OUT/changed"; fi
exit 0
`;
const IGNORING = '#!/bin/sh\necho "plain checks"\nexit 0\n';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function setup({ checks = RECORDING, withOrigin = true } = {}) {
  const dir = tempDir('factory-mode-');
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'root');
  const out = join(dir, 'out');
  mkdirSync(out);
  mkdirSync(join(root, 'factory'), { recursive: true });
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'factory/jobs/\n.worktrees/\nignored.log\n');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main' })); // the fake origin only has main
  writeFileSync(join(root, 'factory/checks.sh'), checks, { mode: 0o755 });
  for (const f of ['keep.txt', 'gone.txt', 'old-name.txt', 'edit.txt']) writeFileSync(join(root, f), `${f}\n`);
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'fetch', '-q', 'origin');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'origin/main');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ id: ID, issue: 1, branch: `factory/${ID}`, worktree, stage: 'gate', round: 1, max_rounds: 3 }));
  if (!withOrigin) git(root, 'remote', 'remove', 'origin');
  const base = { ...process.env, ...isolatedHomeEnv(), ...GIT_ENV, FACTORY_ROOT: root, OUT: out };
  delete base.FACTORY_CHECK_MODE;
  delete base.FACTORY_CHANGED_FILES;
  const call = (bin, args, extra = {}, input = '') => spawnSync('sh', [join(repo, 'factory/bin', bin), ...args], { encoding: 'utf8', input, env: { ...base, ...extra } });
  return {
    root, worktree, jobDir, out, call,
    nudge: (...args) => call('nudge', [ID, ...args]),
    modes: () => (existsSync(join(out, 'modes')) ? readFileSync(join(out, 'modes'), 'utf8').trim().split('\n') : []),
    changed: () => readFileSync(join(out, 'changed'), 'utf8'),
  };
}

test('AC-2: focused lists exactly the paths changed against the base (committed, uncommitted, untracked, deleted, renamed), sorted, once', () => {
  const t = setup();
  const w = t.worktree;
  writeFileSync(join(w, 'committed.txt'), 'c\n');
  mkdirSync(join(w, 'sub'));
  writeFileSync(join(w, 'sub/new.txt'), 'n\n');
  git(w, 'add', '.');
  git(w, 'commit', '-q', '-m', 'work');
  writeFileSync(join(w, 'edit.txt'), 'changed\n'); // uncommitted edit
  writeFileSync(join(w, 'untracked.txt'), 'u\n');
  writeFileSync(join(w, 'ignored.log'), 'x\n'); // ignored: never listed
  writeFileSync(join(w, 'sub/new.txt'), 'edited again\n'); // committed and edited again: one line
  rmSync(join(w, 'gone.txt'));
  git(w, 'mv', 'old-name.txt', 'new-name.txt');
  const res = t.nudge();
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(t.modes(), ['focused']);
  assert.equal(t.changed(), ['committed.txt', 'edit.txt', 'gone.txt', 'new-name.txt', 'old-name.txt', 'sub/new.txt', 'untracked.txt'].join('\n') + '\n');
  assert.equal(existsSync(join(t.jobDir, 'changed-files.txt')), false, 'the list is a throwaway, not left in the job folder');
});

test('AC-2: a focused nudge with no change lists nothing, and runs focused', () => {
  const t = setup();
  assert.equal(t.nudge().status, 0);
  assert.deepEqual(t.modes(), ['focused']);
  assert.equal(t.changed(), '');
});

test('AC-2: when the changes cannot be computed (no base), the nudge runs full instead of guessing', () => {
  const t = setup({ withOrigin: false });
  writeFileSync(join(t.worktree, 'x.txt'), 'x\n');
  assert.equal(t.nudge().status, 0);
  assert.deepEqual(t.modes(), ['full']);
  assert.equal(t.changed(), 'none\n');
});

test('AC-3: --full, the gate and the merge run full, even if the environment says focused', () => {
  const t = setup();
  const polluted = { FACTORY_CHECK_MODE: 'focused', FACTORY_CHANGED_FILES: join(t.out, 'forged') };
  assert.equal(t.nudge('--full').status, 0);
  writeFileSync(join(t.worktree, 'a.txt'), 'a\n'); // a new tree: nothing is reused
  assert.equal(t.call('nudge', [ID, '--full'], polluted).status, 0);
  git(t.worktree, 'add', '.');
  git(t.worktree, 'commit', '-q', '-m', 'work');
  assert.equal(t.call('gate', [ID], polluted).status, 0);
  assert.deepEqual(t.modes(), ['full', 'full', 'full']);
  assert.equal(t.changed(), 'none\n');
});

test('without a job id the nudge runs nothing: an old Stop hook neither runs the checks nor traps the builder', () => {
  const t = setup();
  const transcript = join(t.out, 'transcript.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { content: `Job folder: factory/jobs/${ID}/` } })}\n`);
  const res = t.call('nudge', [], {}, JSON.stringify({ transcript_path: transcript, stop_hook_active: false }));
  assert.equal(res.status, 64, 'a usage error, never 2 (which would keep a builder working)');
  assert.match(res.stderr, /usage: nudge <job-id> \[--full\]/);
  assert.deepEqual(t.modes(), []);
});

test('AC-2: paths with spaces stay whole, one per line', () => {
  const t = setup();
  writeFileSync(join(t.worktree, 'my file.txt'), 'x\n');
  mkdirSync(join(t.worktree, 'a dir'));
  writeFileSync(join(t.worktree, 'a dir/b c.txt'), 'x\n');
  assert.equal(t.nudge().status, 0);
  assert.deepEqual(t.modes(), ['focused']);
  assert.equal(t.changed(), 'a dir/b c.txt\nmy file.txt\n');
});

test('AC-2: a changed path with a newline falls back to full and says so; nothing is left behind', () => {
  const t = setup();
  writeFileSync(join(t.worktree, 'bad\nname.txt'), 'x\n');
  const res = t.nudge();
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(t.modes(), ['full']);
  assert.equal(t.changed(), 'none\n');
  assert.match(res.stderr, /contains a newline or is not valid UTF-8; running the full checks/);
});

test('the changed-files folder is gone after the run, a stale one left by a killed nudge is swept, and a temp dir that cannot be made means full', () => {
  const t = setup({ checks: '#!/bin/sh\necho "$FACTORY_CHANGED_FILES" > "$OUT/path"\nexit 0\n' });
  const tmp = tempDir('factory-mode-tmp-');
  const stale = join(tmp, 'factory-changed-old');
  const fresh = join(tmp, 'factory-changed-new');
  mkdirSync(stale);
  mkdirSync(fresh);
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(stale, old, old);
  assert.equal(t.call('nudge', [ID], { TMPDIR: tmp }).status, 0);
  const listed = readFileSync(join(t.out, 'path'), 'utf8').trim();
  assert.ok(listed.startsWith(tmp) || listed.includes('factory-changed-'));
  assert.equal(existsSync(dirname(listed)), false, 'the folder itself is removed');
  assert.equal(existsSync(stale), false, 'the stale folder is swept');
  assert.equal(existsSync(fresh), true, 'a recent one (maybe another nudge) is kept');
  const bad = setup();
  writeFileSync(join(bad.worktree, 'n.txt'), 'n\n');
  assert.equal(bad.call('nudge', [ID], { TMPDIR: join(tmp, 'missing') }).status, 0);
  assert.deepEqual(bad.modes(), ['full'], 'creating the temp folder failed: run everything');
});

test('AC-2: a changed path that is not valid UTF-8 falls back to full', (ctx) => {
  const t = setup();
  try {
    writeFileSync(Buffer.concat([Buffer.from(`${t.worktree}/bad-`), Buffer.from([0xff, 0xfe]), Buffer.from('.txt')]), 'x\n');
  } catch {
    ctx.skip('this file system rejects non-UTF-8 names');
    return;
  }
  assert.equal(t.nudge().status, 0);
  assert.deepEqual(t.modes(), ['full']);
});

test('AC-1: a checks.sh that ignores the variables gives the same result in nudge, --full and the gate', () => {
  for (const [checks, code] of [[IGNORING, 0], ['#!/bin/sh\necho broken >&2\nexit 1\n', 2]]) {
    const t = setup({ checks });
    writeFileSync(join(t.worktree, 'x.txt'), 'x\n');
    assert.equal(t.nudge().status, code);
    assert.equal(t.nudge('--full').status, code);
    git(t.worktree, 'add', '.');
    git(t.worktree, 'commit', '-q', '-m', 'work');
    assert.equal(t.call('gate', [ID]).status, code === 0 ? 0 : 1);
  }
});

test('every nudge runs the checks: nothing is reused or counted, and checks.max_runs_per_round is accepted and ignored', () => {
  const t = setup();
  const config = JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8'));
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...config, checks: { ...config.checks, max_runs_per_round: 1 } }));
  for (let i = 0; i < 7; i += 1) assert.equal(t.nudge().status, 0, `run ${i + 1}`);
  assert.equal(t.nudge('--full').status, 0);
  assert.deepEqual(t.modes(), [...Array(7).fill('focused'), 'full'], 'same tree, every call ran');
  for (const f of ['nudge.json', 'nudge.lock', 'nudge.log']) assert.equal(existsSync(join(t.jobDir, f)), false, `${f} not written on a pass`);
});

test('the gate runs its own checks: a focused nudge pass cannot weaken it', () => {
  const t = setup({ checks: '#!/bin/sh\nif [ -f BROKEN ]; then exit 1; fi\nexit 0\n' });
  assert.equal(t.nudge().status, 0);
  writeFileSync(join(t.worktree, 'BROKEN'), 'x\n');
  git(t.worktree, 'add', '.');
  git(t.worktree, 'commit', '-q', '-m', 'work');
  assert.equal(t.call('gate', [ID]).status, 1);
  assert.doesNotMatch(readFileSync(join(repo, 'factory/lib/gate.js'), 'utf8'), /nudge\.json|readStamp/);
});

test('nudge usage: a job id is required, extra arguments are refused', () => {
  const t = setup();
  assert.equal(t.call('nudge', []).status, 64);
  assert.equal(t.call('nudge', ['--full']).status, 64);
  assert.equal(t.call('nudge', [ID, '--wat']).status, 64);
  assert.equal(t.call('nudge', [ID, ID]).status, 64);
});

test('AC-4: the checks.sh template passes sh -n, documents both variables, shows Node, Go and Python, and is what a stack-less repo gets', async () => {
  const file = join(repo, 'factory/templates/checks.sh');
  const text = readFileSync(file, 'utf8');
  assert.equal(spawnSync('sh', ['-n', file]).status, 0);
  for (const word of ['FACTORY_CHECK_MODE', 'FACTORY_CHANGED_FILES', 'focused', 'full', 'Node:', 'Go:', 'Python:', 'only docs changed']) assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /smoke/i);
  const { detectChecks } = await import(join(repo, 'cli/src/installer/checks.js'));
  assert.equal(detectChecks({ files: [], packageJson: null, read: () => '' }).script, text);
});

// Runs the template with a fake test command: its "TODO" line is the part a repo replaces, so the
// run reaches it exactly when the tests would have run.
function template(mode, listContent, { asDir = false } = {}) {
  const dir = tempDir('factory-template-');
  const list = join(dir, 'files');
  if (asDir) mkdirSync(list);
  else writeFileSync(list, listContent);
  const res = spawnSync('sh', [join(repo, 'factory/templates/checks.sh')], { encoding: 'utf8', env: { ...process.env, FACTORY_CHECK_MODE: mode, FACTORY_CHANGED_FILES: list } });
  const testsRan = /TODO add this repo's test command/.test(res.stderr);
  const skipped = /only docs changed/.test(res.stdout);
  return { status: res.status, testsRan, skipped };
}

test('AC-4: the template skips the tests for a docs-only focused diff (exit 0, tests really skipped)', () => {
  const r = template('focused', 'README.md\ndocs/a.md\ndocs/sub/b.png\nCHANGELOG.md\n');
  assert.deepEqual(r, { status: 0, testsRan: false, skipped: true });
});

test('AC-4: the template runs the tests when anything outside docs/README/CHANGELOG changed, in full mode, or on an empty list', () => {
  for (const [mode, list] of [['focused', 'README.md\nsrc/a.js\n'], ['focused', 'roles/x.md\n'], ['focused', 'sub/README.md\n'], ['full', 'README.md\n'], ['focused', '']]) {
    assert.deepEqual(template(mode, list), { status: 0, testsRan: true, skipped: false }, `${mode} ${JSON.stringify(list)}`);
  }
});

test('AC-4: the template runs everything when the list cannot be read (grep error), never skips', () => {
  assert.deepEqual(template('focused', '', { asDir: true }), { status: 0, testsRan: true, skipped: false });
});

test('AC-3: the generated Claude builder (eminzo install) has no nudge Stop hook: the full checks run only in the gate', async () => {
  const { claudeAgent } = await import(join(repo, 'cli/src/adapters.js'));
  const source = readFileSync(join(repo, '.claude/agents/eminzo-builder.md'), 'utf8');
  const out = claudeAgent(source, { role: readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8'), roleName: 'builder', version: '1.0.0' });
  assert.doesNotMatch(out, /command: .*eminzo nudge/);
  assert.match(out, /command: .*eminzo ensure-output/);
});

test('the providers say it: the builder runs targeted tests, the gate runs the full checks, no skill nudges before the gate', () => {
  const read = (f) => readFileSync(join(repo, f), 'utf8');
  assert.doesNotMatch(read('.agents/skills/eminzo-factory/SKILL.md'), /run `factory\/bin\/nudge <id> --full`/);
  assert.match(read('.codex/agents/eminzo-builder.toml'), /factory\/roles\/builder\.md/);
  assert.match(read('factory/roles/builder.md'), /test files you wrote or changed/);
  assert.match(read('factory/roles/builder.md'), /gate runs the full checks/);
});

test('the engine and roles stay generic: no repo, product or suite names in the scoped-checks code', () => {
  for (const f of ['factory/lib/nudge.js', 'factory/lib/check-stamp.js', 'factory/lib/gate.js', 'factory/roles/builder.md', 'factory/templates/checks.sh']) {
    assert.doesNotMatch(readFileSync(join(repo, f), 'utf8'), /smoke|eminzo-ai-factory|bqsistemas/i, f);
  }
});
