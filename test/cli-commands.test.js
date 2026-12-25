// The eminzo command: engine commands run the packaged engine on the repo of the current
// directory (EMINZO_ENGINE set, the repo's `engine` range enforced), a repo that commits its own
// engine keeps running it, and install/uninstall/doctor/show manage the user-level adapters.
// Each test spawns cli/bin/eminzo.js with a throwaway HOME and a dist built once into a temp folder.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
const configText = readFileSync(join(repo, 'factory/templates/config.json'), 'utf8');
let dist;

before(() => {
  dist = join(tempDir('eminzo-cmd-dist-'), 'dist');
  build({ out: dist });
});

const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

/** A temp HOME and a temp folder for repos; `run` spawns eminzo there. */
function sandbox() {
  const dir = tempDir('eminzo-cmd-');
  const home = join(dir, 'home');
  mkdirSync(home);
  // Fake claude and codex first on PATH: install registers its MCP server through them, never through a real one.
  const env = { ...process.env, ...GIT_ENV, HOME: home, EMINZO_DIST: dist, PATH: `${fakeAgentClis(dir)}${delimiter}${process.env.PATH}` };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.EMINZO_ENGINE;
  delete env.FACTORY_ROOT;
  const run = (args, { cwd = dir, extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  return { dir, home, env, run };
}

/** A git repo under `dir` with factory/config.json (engine range `engine`, omitted when null). */
function repoWith(dir, { engine = `${version.split('.').slice(0, 2).join('.')}.x`, config = true } = {}) {
  const root = join(dir, 'repo');
  mkdirSync(join(root, 'factory'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, env: { ...process.env, ...GIT_ENV } });
  if (config) {
    const cfg = JSON.parse(configText.replace('__REPO__', 'https://github.com/acme/shop').replace('__BASE__', 'origin/main'));
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify(engine === null ? cfg : { engine, ...cfg }, null, 2));
  }
  return root;
}

test('--version prints the package version; help lists the commands; an unknown command is a usage error', () => {
  const t = sandbox();
  assert.equal(t.run(['--version']).stdout.trim(), version);
  const help = t.run(['help']);
  assert.equal(help.status, 0);
  for (const cmd of ['install', 'uninstall', 'doctor', 'enable', 'show', 'job', 'setup']) assert.match(help.stdout, new RegExp(`\\b${cmd}\\b`));
  const bad = t.run(['frobnicate']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown command: frobnicate/);
});

test('an engine command outside an enabled repo says to enable the factory', () => {
  const t = sandbox();
  const root = repoWith(t.dir, { config: false });
  const res = t.run(['job', 'summary'], { cwd: root });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no factory in this repo; run \/eminzo-factory enable/);
});

test('an engine command outside a git repository is refused', () => {
  const t = sandbox();
  const res = t.run(['job', 'summary'], { cwd: t.home });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not inside a git repository/);
});

test('eminzo sync runs the packaged engine outside a git repository (Eminzo desktop runs it from the home folder)', () => {
  const t = sandbox();
  const used = t.run(['sync', 'use'], { cwd: t.home });
  assert.equal(used.status, 0, used.stderr);
  assert.deepEqual(JSON.parse(used.stdout), { active: null, needs_use: false, error: null });
  const shared = t.run(['sync', 'share', 'acme/shop'], { cwd: t.home });
  assert.equal(shared.status, 1);
  assert.doesNotMatch(shared.stderr, /not inside a git repository|no factory in this repo/);
  assert.equal(JSON.parse(shared.stdout).error, 'not_paired');
});

test('eminzo sync runs the packaged engine in a git repository without a factory', () => {
  const t = sandbox();
  const root = repoWith(t.dir, { config: false });
  const used = t.run(['sync', 'use'], { cwd: root });
  assert.equal(used.status, 0, used.stderr);
  assert.equal(JSON.parse(used.stdout).error, null);
});

test('AC-8: eminzo status runs the packaged engine anywhere and rejects wrong use', () => {
  const t = sandbox();
  const extra = { EMINZO_INDEX_PATH: join(t.dir, 'none', 'index.sqlite'), EMINZO_CHECKS_LOCK: 'off' };
  const plain = repoWith(join(t.dir, 'a'), { config: false });
  const own = repoWith(join(t.dir, 'b'));
  mkdirSync(join(own, 'factory/lib'), { recursive: true });
  writeFileSync(join(own, 'factory/lib/job.js'), '// committed engine\n');
  for (const cwd of [t.home, plain, own]) {
    const res = t.run(['status'], { cwd, extra });
    assert.equal(res.status, 1, res.stderr);
    assert.match(res.stderr, /^status: the job index is not available \(missing\)/);
    assert.doesNotMatch(res.stderr, /not inside a git repository|no factory in this repo|factory\/bin\/status/);
    const json = t.run(['status', '--json'], { cwd, extra });
    assert.equal(JSON.parse(json.stdout).index.reason, 'missing');
  }
  for (const args of [['--watch', '--json'], ['--watch'], ['--stale', '0'], ['--repo'], ['--bogus']]) {
    const res = t.run(['status', ...args], { cwd: t.home, extra });
    assert.equal(res.status, 2, args.join(' '));
    assert.match(res.stderr, /^usage: /);
    assert.equal(res.stderr.trim().split('\n').length, 1);
  }
});

test('inside an enabled repo, eminzo sync keeps the repo\'s engine range and committed engine', () => {
  const t = sandbox();
  const pinned = repoWith(join(t.dir, 'a'), { engine: '9.9.x' });
  const refused = t.run(['sync', 'use'], { cwd: pinned });
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes(`engine ${version} does not satisfy "9.9.x" in factory/config.json`), refused.stderr);
  const own = repoWith(join(t.dir, 'b'));
  mkdirSync(join(own, 'factory/lib'), { recursive: true });
  mkdirSync(join(own, 'factory/bin'), { recursive: true });
  writeFileSync(join(own, 'factory/lib/job.js'), '// committed engine\n');
  writeFileSync(join(own, 'factory/bin/sync'), '#!/bin/sh\necho "repo sync $*"\n', { mode: 0o755 });
  const res = t.run(['sync', 'use'], { cwd: own });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'repo sync use');
});

test('an engine command runs the packaged engine on the repo of the current directory', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  const res = t.run(['job', 'config', 'language'], { cwd: root });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'language team "es"');
  assert.equal(res.stderr, '');
  const init = t.run(['init'], { cwd: root, extra: { FACTORY_TODAY: '2026-11-08' } });
  assert.equal(init.status, 0, init.stderr);
  assert.match(readFileSync(join(root, 'factory/project.md'), 'utf8'), /first draft from `eminzo init`/, 'the engine knows it runs as eminzo');
});

test('eminzo base runs the packaged engine; the base it cannot resolve is UNKNOWN (exit 3)', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  assert.match(t.run(['help']).stdout, /eminzo base\b/);
  const res = t.run(['base'], { cwd: root });
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stdout, /^base: UNKNOWN origin\/main: cannot resolve origin\/main/m);
  assert.equal(t.run(['base', '--what'], { cwd: root }).status, 2);
});

test('the repo\'s engine range is enforced; a missing range only warns', () => {
  const t = sandbox();
  const pinned = repoWith(join(t.dir, 'a'), { engine: '9.9.x' });
  const refused = t.run(['job', 'summary'], { cwd: pinned });
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes(`engine ${version} does not satisfy "9.9.x" in factory/config.json`), refused.stderr);
  const invalid = repoWith(join(t.dir, 'b'), { engine: 'latest' });
  const bad = t.run(['job', 'summary'], { cwd: invalid });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /factory\/config\.json: engine: "latest" is not a supported range/);
  const loose = repoWith(join(t.dir, 'c'), { engine: null });
  const warned = t.run(['job', 'summary'], { cwd: loose });
  assert.equal(warned.status, 0, warned.stderr);
  assert.match(warned.stderr, new RegExp(`warning: factory/config.json has no "engine" range; running eminzo ${version.replace(/\./g, '\\.')}`));
});

test('a repo that commits its own engine keeps running it, without EMINZO_ENGINE', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  mkdirSync(join(root, 'factory/lib'), { recursive: true });
  mkdirSync(join(root, 'factory/bin'), { recursive: true });
  writeFileSync(join(root, 'factory/lib/job.js'), '// committed engine\n');
  writeFileSync(join(root, 'factory/bin/job'), '#!/bin/sh\necho "repo engine $* ${EMINZO_ENGINE:-unset}"\n', { mode: 0o755 });
  const res = t.run(['job', 'summary'], { cwd: root, extra: { EMINZO_ENGINE: '/elsewhere' } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'repo engine summary unset');
});

test('install writes the adapters under HOME, is idempotent, and records what it wrote', () => {
  const t = sandbox();
  const dry = t.run(['install', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /create ~\/\.claude\/skills\/eminzo-factory\/SKILL\.md/);
  assert.equal(existsSync(join(t.home, '.claude')), false, 'dry run writes nothing');

  const first = t.run(['install']);
  assert.equal(first.status, 0, first.stderr);
  for (const rel of ['.claude/skills/eminzo-factory/SKILL.md', '.claude/agents/eminzo-worker.md', '.agents/skills/eminzo-factory/SKILL.md', '.codex/agents/eminzo-worker.toml']) {
    assert.ok(existsSync(join(t.home, rel)), rel);
  }
  const manifest = JSON.parse(readFileSync(join(t.home, '.eminzo/install.json'), 'utf8'));
  assert.equal(manifest.version, version);
  assert.equal(manifest.files.length, 44);

  const again = t.run(['install']);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /^(create|update)/m);
  assert.match(again.stdout, /up to date/);
});

test('install keeps a file it did not write or that the user changed, unless --force', () => {
  const t = sandbox();
  mkdirSync(join(t.home, '.claude/agents'), { recursive: true });
  writeFileSync(join(t.home, '.claude/agents/eminzo-approver.md'), 'mine\n');
  const res = t.run(['install']);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /skip ~\/\.claude\/agents\/eminzo-approver\.md \(not written by eminzo\)/);
  assert.equal(readFileSync(join(t.home, '.claude/agents/eminzo-approver.md'), 'utf8'), 'mine\n');
  assert.ok(existsSync(join(t.home, '.claude/agents/eminzo-worker.md')), 'the rest is installed');

  writeFileSync(join(t.home, '.claude/agents/eminzo-worker.md'), 'edited\n');
  const changed = t.run(['install']);
  assert.match(changed.stdout, /skip ~\/\.claude\/agents\/eminzo-worker\.md \(changed since eminzo installed it\)/);
  const forced = t.run(['install', '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.notEqual(readFileSync(join(t.home, '.claude/agents/eminzo-worker.md'), 'utf8'), 'edited\n');
  assert.notEqual(readFileSync(join(t.home, '.claude/agents/eminzo-approver.md'), 'utf8'), 'mine\n');
});

test('install keeps a retired classic agent the user changed and names it in a warning; an untouched one is removed', () => {
  const t = sandbox();
  t.run(['install']);
  const manifestFile = join(t.home, '.eminzo/install.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  const plant = (rel, text, recordedAs) => {
    writeFileSync(join(t.home, rel), text);
    manifest.files.push({ path: rel, sha256: hash(recordedAs) });
  };
  plant('.claude/agents/eminzo-builder.md', 'edited\n', 'as installed\n');
  plant('.claude/agents/eminzo-intake.md', 'as installed\n', 'as installed\n');
  writeFileSync(manifestFile, JSON.stringify(manifest));
  const res = t.run(['install']);
  assert.match(res.stdout, /keep ~\/\.claude\/agents\/eminzo-builder\.md \(changed since eminzo installed it\)/);
  assert.match(res.stdout, /warning: ~\/\.claude\/agents\/eminzo-builder\.md is a retired factory agent .* delete it by hand/);
  assert.ok(existsSync(join(t.home, '.claude/agents/eminzo-builder.md')));
  assert.equal(existsSync(join(t.home, '.claude/agents/eminzo-intake.md')), false);
  assert.doesNotMatch(res.stdout, /warning: .*eminzo-intake/);
  // One that was never recorded is named too, and left alone.
  writeFileSync(join(t.home, '.codex/agents/eminzo-spec-writer.toml'), 'by hand\n');
  const third = t.run(['install']);
  assert.match(third.stdout, /warning: ~\/\.codex\/agents\/eminzo-spec-writer\.toml is a retired factory agent/);
  assert.equal(readFileSync(join(t.home, '.codex/agents/eminzo-spec-writer.toml'), 'utf8'), 'by hand\n');
});

test('engine commands refuse adapters installed by another version', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  mkdirSync(join(t.home, '.eminzo'), { recursive: true });
  writeFileSync(join(t.home, '.eminzo/install.json'), JSON.stringify({ version: '0.0.1', files: [] }));
  const res = t.run(['job', 'summary'], { cwd: root });
  assert.equal(res.status, 1);
  assert.match(res.stderr, new RegExp(`the installed skill and agents are from eminzo 0\\.0\\.1, the engine is ${version.replace(/\./g, '\\.')}; run: eminzo install`));
});

test('uninstall removes only the unchanged files install wrote', () => {
  const t = sandbox();
  t.run(['install']);
  writeFileSync(join(t.home, '.claude/agents/eminzo-worker.md'), 'edited\n');
  mkdirSync(join(t.home, '.claude/agents'), { recursive: true });
  writeFileSync(join(t.home, '.claude/agents/other.md'), 'not ours\n');
  const res = t.run(['uninstall']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /keep ~\/\.claude\/agents\/eminzo-worker\.md \(changed since eminzo installed it\)/);
  assert.equal(existsSync(join(t.home, '.claude/skills/eminzo-factory')), false);
  assert.equal(existsSync(join(t.home, '.claude/agents/eminzo-approver.md')), false);
  assert.ok(existsSync(join(t.home, '.claude/agents/eminzo-worker.md')));
  assert.ok(existsSync(join(t.home, '.claude/agents/other.md')));
  assert.equal(existsSync(join(t.home, '.eminzo/install.json')), false);
});

test('show prints an engine role or template and nothing else', () => {
  const t = sandbox();
  const role = t.run(['show', 'roles/builder.md']);
  assert.equal(role.status, 0, role.stderr);
  assert.equal(role.stdout, readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8'));
  assert.equal(t.run(['show', 'templates/project.md']).status, 0);
  for (const bad of ['lib/job.js', '../factory/config.json', 'roles/../lib/job.js', 'roles/nope.md']) {
    const res = t.run(['show', bad]);
    assert.notEqual(res.status, 0, bad);
  }
});

test('doctor passes when everything is in place and names each failing check otherwise', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  const tools = join(t.dir, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  symlinkSync(bin, join(tools, 'eminzo'));
  const extra = { FACTORY_GH: join(tools, 'gh'), PATH: `${tools}:${process.env.PATH}` };
  const before = t.run(['doctor'], { cwd: root, extra });
  assert.equal(before.status, 1);
  assert.match(before.stdout, /FAIL\s+adapters: not installed; run: eminzo install/);
  t.run(['install']);
  const after = t.run(['doctor'], { cwd: root, extra });
  assert.equal(after.status, 0, after.stdout);
  assert.match(after.stdout, /ok\s+engine range/);
});

test('a partial install (a skipped file) blocks engine commands until a full one', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  mkdirSync(join(t.home, '.claude/agents'), { recursive: true });
  writeFileSync(join(t.home, '.claude/agents/eminzo-approver.md'), 'mine\n');
  assert.equal(t.run(['install']).status, 1);
  assert.equal(JSON.parse(readFileSync(join(t.home, '.eminzo/install.json'), 'utf8')).version, 'partial');
  const res = t.run(['job', 'summary'], { cwd: root });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /the last eminzo install skipped files/);
  assert.equal(t.run(['install', '--force']).status, 0);
  assert.equal(t.run(['job', 'summary'], { cwd: root }).status, 0);
});

test('a SIGTERM to eminzo reaches the engine it started', async () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  mkdirSync(join(root, 'factory/lib'), { recursive: true });
  mkdirSync(join(root, 'factory/bin'), { recursive: true });
  writeFileSync(join(root, 'factory/lib/job.js'), '// committed engine\n');
  const pidFile = join(t.dir, 'engine.pid');
  writeFileSync(join(root, 'factory/bin/job'), `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, { mode: 0o755 });
  const child = spawn(process.execPath, [bin, 'job', 'summary'], { cwd: root, env: t.env, stdio: 'ignore' });
  const exited = new Promise((ok) => child.on('exit', (code, signal) => ok({ code, signal })));
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  for (let i = 0; i < 100 && !existsSync(pidFile); i += 1) await wait(50);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  child.kill('SIGTERM');
  const { code } = await exited;
  assert.equal(code, 143, 'eminzo exits with 128+SIGTERM');
  let alive = true;
  for (let i = 0; i < 40 && alive; i += 1) {
    try { process.kill(pid, 0); await wait(50); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the engine process stopped too');
});

test('doctor --json gives each check an id and the state of the repository', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  const tools = join(t.dir, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  symlinkSync(bin, join(tools, 'eminzo'));
  const extra = { FACTORY_GH: join(tools, 'gh'), PATH: `${tools}:${process.env.PATH}` };
  t.run(['install']);
  const res = t.run(['doctor', '--json'], { cwd: root, extra });
  assert.equal(res.status, 0, res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.version, version);
  assert.equal(out.ok, true);
  assert.deepEqual(out.checks.map((c) => c.id), ['node', 'sqlite', 'git', 'gh', 'path', 'adapters', 'engine', 'setup']);
  assert.ok(out.checks.every((c) => ['ok', 'warn', 'fail'].includes(c.level) && c.name && c.detail));
  assert.equal(out.repository.root, realpathSync(root));
  assert.equal(out.repository.enabled, true);
  assert.equal(out.repository.committedEngine, false);
  assert.equal(out.repository.engine, `${version.split('.').slice(0, 2).join('.')}.x`);
  assert.equal(out.repository.engineOk, true);
  assert.equal(out.repository.setup, false);

  const outside = JSON.parse(t.run(['doctor', '--json'], { cwd: t.dir, extra }).stdout);
  assert.equal(outside.repository, null);
  const bare = repoWith(join(t.dir, 'bare'), { config: false });
  const notEnabled = JSON.parse(t.run(['doctor', '--json'], { cwd: bare, extra }).stdout);
  assert.equal(notEnabled.repository.enabled, false);
  assert.equal(notEnabled.checks.find((c) => c.id === 'repository').level, 'warn');
});

test('eminzo profile <id> runs the engine\'s job <id> profile', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  const res = t.run(['profile', '042-none'], { cwd: root });
  assert.equal(res.status, 1, 'the job does not exist: the engine refuses it, so the alias reached job.js');
  assert.match(res.stderr, /042-none/);
  const bare = t.run(['profile'], { cwd: root });
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /usage: eminzo profile <job-id>/);
});

test('in a repo whose committed engine has no factory/bin/profile, eminzo profile runs its job script', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  mkdirSync(join(root, 'factory/lib'), { recursive: true });
  mkdirSync(join(root, 'factory/bin'), { recursive: true });
  writeFileSync(join(root, 'factory/lib/job.js'), '// committed engine\n');
  writeFileSync(join(root, 'factory/bin/job'), '#!/bin/sh\necho "repo job $*"\n', { mode: 0o755 });
  const res = t.run(['profile', '042-x'], { cwd: root });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'repo job 042-x profile');
});

test('eminzo nudge passes --full through to the engine: focused by hand, full with the flag', () => {
  const t = sandbox();
  const root = repoWith(t.dir, { engine: null });
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' }, encoding: 'utf8' });
  writeFileSync(join(root, 'factory/checks.sh'), '#!/bin/sh\necho "$FACTORY_CHECK_MODE" >> "$OUT"\n', { mode: 0o755 });
  writeFileSync(join(root, 'a.txt'), 'a\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const worktree = join(t.dir, 'wt');
  git(root, 'worktree', 'add', '-q', worktree, '-b', 'factory/007-x', 'HEAD');
  const jobDir = join(root, 'factory/jobs/007-x');
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ id: '007-x', worktree }));
  const out = join(t.dir, 'modes');
  const extra = { OUT: out, FACTORY_CHECK_MODE: 'focused' };
  assert.equal(t.run(['nudge', '007-x'], { cwd: root, extra }).status, 0);
  writeFileSync(join(worktree, 'b.txt'), 'b\n'); // a new tree: nothing is reused
  const full = t.run(['nudge', '007-x', '--full'], { cwd: root, extra });
  assert.equal(full.status, 0, full.stderr);
  assert.equal(readFileSync(out, 'utf8'), 'focused\nfull\n');
});

test('eminzo selfcheck <id> is `job <id> selfcheck`; eminzo protect-tests is the builder hook', () => {
  const t = sandbox();
  const root = repoWith(t.dir, { engine: null });
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' }, encoding: 'utf8' });
  const cfg = JSON.parse(readFileSync(join(root, 'factory/config.json'), 'utf8'));
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...cfg, protected_tests: ['test/guarded.test.js'] }));
  mkdirSync(join(root, 'test'));
  writeFileSync(join(root, 'test/guarded.test.js'), '// guarded\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const worktree = join(t.dir, 'wt');
  git(root, 'worktree', 'add', '-q', worktree, '-b', 'factory/007-x', 'HEAD');
  const jobDir = join(root, 'factory/jobs/007-x');
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ id: '007-x', worktree }));
  writeFileSync(join(jobDir, 'spec.md'), '# Spec: x\n- AC-1: a thing\n');
  writeFileSync(join(jobDir, 'plan.md'), '## Files that change\n## Order of work\n## Risks\n## Proof\n');
  const missing = t.run(['selfcheck', '007-x'], { cwd: root });
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /selfcheck: warning: AC-1 has no test/);
  assert.match(missing.stdout, /AC-1 has no test/);
  writeFileSync(join(worktree, 'x.test.js'), "test('AC-1: a thing', () => {});\n");
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-q', '-m', 'test');
  const ok = t.run(['selfcheck', '007-x'], { cwd: root });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ok.stdout.trim(), 'selfcheck: ok');
  assert.equal(t.run(['job', '007-x', 'selfcheck'], { cwd: root }).stdout.trim(), 'selfcheck: ok');
  assert.equal(t.run(['selfcheck'], { cwd: root }).status, 2);
  assert.match(t.run(['help']).stdout, /eminzo selfcheck <job-id>/);

  const hook = (file_path) => spawnSync(process.execPath, [bin, 'protect-tests'], { cwd: root, env: { ...t.env }, input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path }, cwd: worktree }), encoding: 'utf8' });
  const denied = hook(join(worktree, 'test/guarded.test.js'));
  assert.equal(denied.status, 2);
  assert.equal(denied.stderr, 'protected test; the gate fails the round\n', 'no engine-range warning before the reason');
  assert.equal(hook(join(worktree, 'src/a.js')).status, 0);
});

test('eminzo mcp serves the read-only factory tools on stdio and stops when stdin closes; --help says how to register it', () => {
  const t = sandbox();
  const root = repoWith(t.dir);
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'factory_overview', arguments: {} } },
  ].map((m) => JSON.stringify(m)).join('\n');
  const res = spawnSync(process.execPath, [bin, 'mcp'], { cwd: root, env: t.env, input: `${lines}\n`, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const [init, call] = res.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(init.result.serverInfo.name, 'eminzo');
  assert.equal(init.result.serverInfo.version, version, 'the server reports the installed engine version');
  assert.equal(call.result.isError, false);
  assert.equal(call.result.structuredContent.summary, 'No jobs on this machine yet.');
  const help = t.run(['mcp', '--help'], { cwd: root });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /claude mcp add --scope user eminzo -- eminzo mcp/);
  assert.match(t.run(['help']).stdout, /eminzo mcp\b/);
});
