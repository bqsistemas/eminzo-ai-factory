// factory/bin/protect-tests: the PreToolUse hook that stops the builder editing a protected test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/protect-tests');
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const REASON = 'protected test; the gate fails the round';

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-protect-')));
  const root = join(dir, 'root');
  mkdirSync(join(root, 'factory'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: ['test/guarded.test.js', './test/other.test.js', 'newdir/sub/new.test.js', 'nb/analysis.ipynb'] }));
  writeFileSync(join(root, 'test/guarded.test.js'), '// guarded\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const worktree = join(root, '.worktrees', '001-wt');
  git(root, 'worktree', 'add', '-q', worktree, '-b', 'factory/001-wt', 'HEAD');
  const call = (input, cwd = worktree, env = {}) => spawnSync('sh', [hook], { cwd, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...GIT_ENV, FACTORY_ROOT: undefined, CLAUDE_PROJECT_DIR: undefined, ...env } });
  return { dir, root, worktree, call };
}

test('AC-1: the hook denies a protected path with the reason and allows every other path', () => {
  const t = setup();
  for (const [tool_name, key] of [['Edit', 'file_path'], ['Write', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']]) {
    const denied = t.call({ tool_name, tool_input: { [key]: join(t.worktree, 'test/guarded.test.js') }, cwd: t.worktree });
    assert.equal(denied.status, 2, `${tool_name} denied`);
    assert.equal(denied.stderr.trim(), REASON);
  }
  const allowed = t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.worktree, 'src/app.js') }, cwd: t.worktree });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stderr, '');
  assert.equal(t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.worktree, 'test/guarded.test.js.bak') } }).status, 0);
});

test('AC-1: relative paths resolve against the hook cwd, and the main checkout copy is protected too', () => {
  const t = setup();
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: 'test/guarded.test.js' }, cwd: t.worktree }).status, 2);
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(t.root, 'test/guarded.test.js') }, cwd: t.worktree }).status, 2);
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(t.worktree, 'test/./other.test.js') }, cwd: t.worktree }).status, 2, 'a ./ entry and a dotted path still match');
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(t.worktree, 'src/../test/guarded.test.js') }, cwd: t.worktree }).status, 2);
});

test('AC-1: the same name in another folder, a file outside any repo and a non-file tool are allowed', () => {
  const t = setup();
  assert.equal(t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.worktree, 'sub/test/guarded.test.js') } }).status, 0);
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(t.dir, 'notes.txt') } }, t.dir).status, 0);
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(tmpdir(), 'nowhere/deep/x.txt') } }, t.dir).status, 0);
  assert.equal(t.call({ tool_name: 'Bash', tool_input: { command: 'ls' } }).status, 0);
});

test('malformed input or a repo without config fails open (the gate is the backstop)', () => {
  const t = setup();
  const bad = spawnSync('sh', [hook], { cwd: t.worktree, input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  const bare = mkdtempSync(join(tmpdir(), 'factory-protect-bare-'));
  git(bare, 'init', '-q', '-b', 'main');
  assert.equal(t.call({ tool_name: 'Edit', tool_input: { file_path: join(bare, 'test/guarded.test.js') } }, bare).status, 0);
});

test('only the Claude builder declares the hook; Codex profiles have none and the gate stays their backstop', () => {
  const builder = readFileSync(join(repo, '.claude/agents/eminzo-builder.md'), 'utf8');
  assert.match(builder, /PreToolUse:\n    - matcher: Edit\|Write\|MultiEdit\|NotebookEdit\n      hooks:\n        - type: command\n          command: '"\$CLAUDE_PROJECT_DIR"\/factory\/bin\/protect-tests'/);
  for (const f of readdirSync(join(repo, '.claude/agents')).filter((n) => n !== 'eminzo-builder.md')) {
    assert.doesNotMatch(readFileSync(join(repo, '.claude/agents', f), 'utf8'), /protect-tests/, f);
  }
  for (const f of readdirSync(join(repo, '.codex/agents'))) assert.doesNotMatch(readFileSync(join(repo, '.codex/agents', f), 'utf8'), /protect-tests|PreToolUse/, f);
});

test('a case variant of a protected path is denied (case-insensitive file systems); the gate needs no such care because git reports the index spelling', () => {
  const t = setup();
  for (const p of ['Test/Guarded.test.js', 'TEST/GUARDED.TEST.JS']) {
    assert.equal(t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.worktree, p) } }).status, 2, p);
  }
});

test('a symlink to a protected file is denied through its leaf, and ".." is applied after symlinks', () => {
  const t = setup();
  mkdirSync(join(t.worktree, 'src/deep'), { recursive: true });
  mkdirSync(join(t.worktree, 'test'), { recursive: true });
  writeFileSync(join(t.worktree, 'test/guarded.test.js'), '// guarded\n');
  symlinkSync('../test/guarded.test.js', join(t.worktree, 'src/x.js'));
  symlinkSync('src/deep', join(t.worktree, 'l'));
  assert.equal(t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.worktree, 'src/x.js') } }).status, 2, 'leaf symlink');
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: 'l/../../test/guarded.test.js' }, cwd: t.worktree }).status, 2, 'l/../.. goes through the link');
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: 'l/../ok.js' }, cwd: t.worktree }).status, 0);
});

test('a protected file that does not exist yet, in a directory that does not exist, is denied (also a notebook_path)', () => {
  const t = setup();
  assert.equal(t.call({ tool_name: 'Write', tool_input: { file_path: join(t.worktree, 'newdir/sub/new.test.js') } }).status, 2);
  assert.equal(t.call({ tool_name: 'NotebookEdit', tool_input: { notebook_path: join(t.worktree, 'nb/analysis.ipynb') } }).status, 2);
  assert.equal(t.call({ tool_name: 'NotebookEdit', tool_input: { notebook_path: join(t.worktree, 'nb/other.ipynb') } }).status, 0);
});

test('the main checkout is read-only except this job\'s build.md and plan.md', () => {
  const t = setup();
  const edit = (file_path, cwd = t.worktree) => t.call({ tool_name: 'Edit', tool_input: { file_path }, cwd });
  for (const f of ['factory/config.json', 'factory/lib/job.js', 'factory/bin/gate', 'factory/checks.sh', 'src/app.js', 'factory/jobs/001-wt/job.json']) {
    const res = edit(join(t.root, f));
    assert.equal(res.status, 2, f);
    assert.match(res.stderr, /main checkout is read-only/);
  }
  for (const f of ['build.md', 'plan.md']) assert.equal(edit(join(t.root, 'factory/jobs/001-wt', f)).status, 0, f);
  assert.equal(edit(join(t.root, 'factory/jobs/002-other/build.md')).status, 2, 'another job\'s file');
  assert.equal(edit(join(t.worktree, 'factory/config.json')).status, 0, 'the same file in the worktree is the builder\'s to change');
});

test('when the job cannot be told from the hook cwd, any job\'s build.md and plan.md are allowed and nothing else in the main checkout', () => {
  const t = setup();
  const edit = (file_path) => t.call({ tool_name: 'Write', tool_input: { file_path }, cwd: t.root }, t.root);
  assert.equal(edit(join(t.root, 'factory/jobs/002-other/plan.md')).status, 0);
  assert.equal(edit(join(t.root, 'factory/jobs/002-other/job.json')).status, 2);
  assert.equal(edit(join(t.root, 'factory/config.json')).status, 2);
});

test('every fail-open path says why on stderr', () => {
  const t = setup();
  const bad = spawnSync('sh', [hook], { cwd: t.worktree, input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.match(bad.stderr, /protect-tests: not enforced: .*not JSON/);
  const bare = mkdtempSync(join(tmpdir(), 'factory-protect-noconfig-'));
  git(bare, 'init', '-q', '-b', 'main');
  const res = t.call({ tool_name: 'Edit', tool_input: { file_path: join(bare, 'a.js') } }, bare);
  assert.equal(res.status, 0);
  assert.match(res.stderr, /protect-tests: not enforced: no readable factory\/config\.json/);
});

// Related repositories: their checkouts are read-only context for every job, factory or not.
function relatedSetup(localConfig) {
  const t = setup();
  writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', repo: 'acme/main', protected_tests: [], related_repos: [{ repo: 'acme/api', description: 'API' }, { repo: 'acme/web', description: 'Web' }] }));
  const mk = (name, withFactory) => {
    const dir = join(t.dir, name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    if (withFactory) { mkdirSync(join(dir, 'factory'), { recursive: true }); writeFileSync(join(dir, 'factory/config.json'), '{}'); }
    writeFileSync(join(dir, 'src/a.js'), '// a\n');
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'init');
    return dir;
  };
  const api = mk('api', false);
  const web = mk('web', true);
  const other = mk('other', false);
  const local = localConfig ? localConfig({ api, web }) : { related_checkouts: { 'acme/api': { path: api }, 'acme/web': { path: web } } };
  if (local !== undefined) writeFileSync(join(t.root, 'factory/config.local.json'), typeof local === 'string' ? local : JSON.stringify(local));
  return { ...t, api, web, other };
}
const edit = (t, file_path) => t.call({ tool_name: 'Edit', tool_input: { file_path }, cwd: t.worktree });

test('a related checkout is read-only whether or not it has a factory, for every file tool', () => {
  const t = relatedSetup();
  for (const [tool_name, key] of [['Edit', 'file_path'], ['Write', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']]) {
    for (const [dir, name, slug] of [[t.api, 'api', 'acme/api'], [t.web, 'web', 'acme/web']]) {
      const res = t.call({ tool_name, tool_input: { [key]: join(dir, 'src/a.js') }, cwd: t.worktree });
      assert.equal(res.status, 2, `${tool_name} ${name}`);
      assert.match(res.stderr, new RegExp(`related repositories are read-only for factory jobs: ${name} is a checkout of ${slug}; read it, never write there`));
    }
  }
  assert.equal(edit(t, join(t.api, 'new/dir/file.js')).status, 2, 'a new file in a new folder');
  assert.equal(edit(t, join(t.api, 'src/../../api/src/a.js')).status, 2, '.. that lands back inside');
});

test('a symlink into a related checkout is denied', () => {
  const t = relatedSetup();
  symlinkSync(join(t.api, 'src'), join(t.worktree, 'linked'));
  symlinkSync(join(t.api, 'src/a.js'), join(t.worktree, 'leaf.js'));
  assert.equal(edit(t, join(t.worktree, 'leaf.js')).status, 2, 'leaf link');
  assert.equal(edit(t, join(t.worktree, 'linked/new.js')).status, 2, 'folder link');
});

test('another worktree of a related repository, an unrelated repo and the job worktree are not denied by the related rule', () => {
  const t = relatedSetup();
  const hosted = join(t.api, '.worktrees', '009-hosted');
  git(t.api, 'worktree', 'add', '-q', hosted, '-b', 'factory/009-hosted', 'HEAD');
  assert.equal(edit(t, join(hosted, 'src/a.js')).status, 0, 'a different worktree of the related repo');
  assert.equal(edit(t, join(t.other, 'src/a.js')).status, 0, 'an unrelated repo without factory');
  assert.equal(edit(t, join(t.worktree, 'src/app.js')).status, 0, "the project's own job worktree");
  assert.equal(edit(t, join(t.root, 'src/app.js')).status, 2, 'main checkout rule intact');
});

test('only entries of related_repos count; a checkout listed only in config.local.json is not locked', () => {
  const t = relatedSetup(({ api, web }) => ({ related_checkouts: { 'acme/api': { path: api }, 'acme/web': { path: web }, 'acme/unlisted': { path: join(tmpdir(), 'nope') } } }));
  const extra = join(t.dir, 'extra');
  mkdirSync(extra, { recursive: true });
  git(extra, 'init', '-q', '-b', 'main');
  writeFileSync(join(t.root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/api': { path: t.api }, 'acme/extra': { path: extra } } }));
  assert.equal(edit(t, join(extra, 'x.js')).status, 0);
  assert.equal(edit(t, join(t.api, 'src/a.js')).status, 2);
});

test('a missing or invalid config.local.json does not crash and keeps the existing behavior', () => {
  for (const local of [undefined, '{ nope', '[]', JSON.stringify({ related_checkouts: 'x' }), JSON.stringify({ related_checkouts: { 'acme/api': { path: 5 } } })]) {
    const t = relatedSetup(() => local);
    const res = edit(t, join(t.api, 'src/a.js'));
    assert.equal(res.status, 0, String(local));
    assert.match(res.stderr, /no readable factory\/config\.json|^$/);
    assert.equal(edit(t, join(t.root, 'src/app.js')).status, 2);
    assert.equal(edit(t, join(t.worktree, 'src/app.js')).status, 0);
  }
});

test('CLAUDE_PROJECT_DIR names the project when the hook cwd is inside a related checkout', () => {
  const t = relatedSetup();
  const inside = (env) => t.call({ tool_name: 'Edit', tool_input: { file_path: join(t.api, 'src/a.js') }, cwd: t.api }, t.api, env);
  assert.equal(inside({ CLAUDE_PROJECT_DIR: t.root }).status, 2, 'project dir set: denied');
  assert.equal(inside({ CLAUDE_PROJECT_DIR: t.worktree }).status, 2, 'a job worktree of the project resolves to the same project');
  assert.equal(inside({}).status, 0, 'unset: the old cwd behavior');
  for (const bad of ['relative/dir', join(t.dir, 'does-not-exist'), join(t.root, 'factory/config.json')]) {
    const res = inside({ CLAUDE_PROJECT_DIR: bad });
    assert.equal(res.status, 0, `invalid ${bad}: falls back to cwd`);
  }
});

test('the related lock says on stderr when it could not be checked, and stays silent when the target is simply elsewhere', () => {
  const t = relatedSetup(() => '{ nope');
  const res = edit(t, join(t.worktree, 'src/app.js'));
  assert.equal(res.status, 0);
  assert.match(res.stderr, /related lock not checked: .*config\.local\.json/);
  const quiet = relatedSetup();
  assert.equal(edit(quiet, join(quiet.other, 'src/a.js')).stderr.includes('related lock'), false);
  assert.equal(edit(quiet, join(quiet.worktree, 'src/app.js')).stderr, '');
});

// A hosted job builds in `<project>/.worktrees/hosted/<name>/<id>`, a worktree of a related checkout.
test('a hosted worktree of a related repository is writable, its checkout and the main checkout are not, and no config note is printed', () => {
  const t = relatedSetup();
  const hosted = join(t.root, '.worktrees', 'hosted', 'api', '009-hosted-api');
  git(t.api, 'worktree', 'add', '-q', hosted, '-b', 'factory/009-hosted-api', 'HEAD');
  const env = { CLAUDE_PROJECT_DIR: t.root };
  const asBuilder = (file_path, tool_name = 'Edit') => t.call({ tool_name, tool_input: { file_path }, cwd: hosted }, hosted, env);
  for (const tool_name of ['Edit', 'Write', 'MultiEdit']) {
    const allowed = asBuilder(join(hosted, 'src/a.js'), tool_name);
    assert.equal(allowed.status, 0, tool_name);
    assert.equal(allowed.stderr, '', 'the related repository has no factory/config.json and the hook says nothing about it');
  }
  assert.equal(asBuilder(join(hosted, 'new/dir/file.js')).status, 0, 'a new file in the hosted worktree');
  const denied = asBuilder(join(t.api, 'src/a.js'));
  assert.equal(denied.status, 2, 'the related checkout itself');
  assert.match(denied.stderr, /related repositories are read-only for factory jobs: api is a checkout of acme\/api/);
  assert.equal(asBuilder(join(t.root, 'src/app.js')).status, 2, 'the main checkout');
  assert.equal(asBuilder(join(t.root, 'factory/jobs/009-hosted-api/build.md')).status, 0, "this job's own build.md");
});

test('a worktree of a related repository outside .worktrees/hosted still prints the missing config note', () => {
  const t = relatedSetup();
  const elsewhere = join(t.dir, 'api-elsewhere');
  git(t.api, 'worktree', 'add', '-q', elsewhere, '-b', 'factory/009-elsewhere', 'HEAD');
  const res = t.call({ tool_name: 'Edit', tool_input: { file_path: join(elsewhere, 'src/a.js') }, cwd: elsewhere }, elsewhere, { CLAUDE_PROJECT_DIR: t.root });
  assert.equal(res.status, 0);
  assert.match(res.stderr, /no readable factory\/config\.json/);
});
