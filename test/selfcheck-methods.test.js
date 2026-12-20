// selfcheck and the verification methods: an acceptance criterion is `[test]`, `[demo]` or `[inspect]` (no tag = test).
//   a. every `test` criterion is named in a test the branch added or changed;
//   b. a job with risk `high` has only `test` criteria;
//   c. a branch that changes a behavior file (not a test, not documentation, not a style file) has at least one `test` criterion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const ID = '001-cards';
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const PLAN = '# Plan\n\n## Files that change\n- src/card.js\n\n## Order of work\n1. test\n\n## Risks\nnone\n\n## Proof\n- AC-1: test/card.test.js\n';
const MAP = '# Project\n\n## Module map\n- `src/`: the app\n- `docs/`: guides\n- `public/`: assets\n\n## Conventions\nnone\n';
const spec = (...acs) => `# Spec: cards\n\n## Acceptance criteria\n${acs.join('\n')}\n`;

function setup({ acs = ['- AC-1 [test]: a', '- AC-2 [demo]: b'], risk, lane, config = {}, intake, specText } = {}) {
  const dir = tempDir('factory-methods-');
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'root');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(join(root, 'factory'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'factory/jobs/\nfactory/board.json\n.worktrees/\n');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: [], ...config }));
  writeFileSync(join(root, 'factory/project.md'), MAP);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/old.js'), 'export {};\n');
  writeFileSync(join(root, 'README.md'), '# cards\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'fetch', '-q', 'origin');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'origin/main');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ id: ID, branch: `factory/${ID}`, worktree, stage: 'build', round: 1, ...(lane ? { lane } : {}), ...(risk ? { intake: { risk } } : {}) }));
  writeFileSync(join(jobDir, 'spec.md'), specText ?? spec(...acs));
  writeFileSync(join(jobDir, 'intake.md'), intake ?? `ACCEPT\n\n# Intake\n\n## Scope\n${acs.join('\n')}\n`);
  writeFileSync(join(jobDir, 'plan.md'), PLAN);
  const env = { ...process.env, ...isolatedHomeEnv(), ...GIT_ENV, FACTORY_ROOT: root, EMINZO_INDEX_PATH: 'off', EMINZO_CHECKS_LOCK: 'off' };
  delete env.NODE_TEST_CONTEXT;
  const commit = (files, { remove = [] } = {}) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(worktree, rel)), { recursive: true });
      writeFileSync(join(worktree, rel), text);
    }
    for (const rel of remove) rmSync(join(worktree, rel));
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-q', '-m', 'feat: work');
  };
  const selfcheck = () => spawnSync('sh', [join(repo, 'factory/bin/selfcheck'), ID], { cwd: root, env, encoding: 'utf8' });
  return { commit, selfcheck };
}
const TEST1 = "test('AC-1: it works', () => {});\n";

// --- a. only `test` criteria need a test -------------------------------------------------------------------------------------

test('a demo criterion needs no test: only the test criterion is looked for', () => {
  const t = setup();
  t.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': TEST1, 'public/card.css': '.card{padding:8px}\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.equal(res.stdout.trim(), 'selfcheck: ok');
});

test('a test criterion without a test warns and names the AC and the rule', () => {
  const t = setup();
  t.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': "test('unrelated', () => {});\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test.*it is a \[test\] criterion/);
  assert.doesNotMatch(res.stdout, /AC-2/);
});

test('an untagged criterion is a test criterion', () => {
  const t = setup({ acs: ['- AC-1: a', '- AC-2 [inspect]: b'] });
  t.commit({ 'src/card.js': 'export {};\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test.*it is a \[test\] criterion/);
});

test('an unknown tag is not a finding: the criterion is a test criterion (an old spec with [x] or [WIP] keeps working)', () => {
  const t = setup({ acs: ['- AC-1 [x]: a', '- AC-2 [WIP]: b'] });
  t.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': "test('AC-1 AC-2', () => {});\n" });
  assert.equal(t.selfcheck().stdout.trim(), 'selfcheck: ok');
  const u = setup({ acs: ['- AC-1 [x]: a'] });
  u.commit({ 'src/card.js': 'export {};\n' });
  const res = u.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test/);
  assert.doesNotMatch(res.stdout, /verification method/);
});

// --- b. high risk keeps strict TDD ---------------------------------------------------------------------------------------------

test('risk high: a demo or inspect criterion is a warning, named with the rule', () => {
  const t = setup({ risk: 'high', acs: ['- AC-1 [test]: a', '- AC-2 [demo]: b', '- AC-3 [inspect]: c'] });
  t.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': TEST1 });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-2 is \[demo\] but the risk is high: every criterion of a high-risk job must be \[test\]/);
  assert.match(res.stdout, /AC-3 is \[inspect\] but the risk is high/);
  assert.doesNotMatch(res.stdout, /AC-1 is/);
});

test('risk high with only test criteria is fine, and risk medium keeps its demo criteria', () => {
  const high = setup({ risk: 'high', acs: ['- AC-1 [test]: a', '- AC-2: b'] });
  high.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': "test('AC-1 AC-2', () => {});\n" });
  assert.equal(high.selfcheck().stdout.trim(), 'selfcheck: ok');
  const medium = setup({ risk: 'medium' });
  medium.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': TEST1 });
  assert.equal(medium.selfcheck().stdout.trim(), 'selfcheck: ok');
});

// --- c. a behavior change needs at least one test criterion -------------------------------------------------------------------

test('a branch that changes behavior files with no test criterion warns', () => {
  const t = setup({ acs: ['- AC-1 [demo]: a', '- AC-2 [inspect]: b'] });
  t.commit({ 'src/card.js': 'export {};\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /the branch changes behavior files \(src\/card\.js\) but no criterion is \[test\]/);
});

test('a deleted code file is a behavior change too', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: b'] });
  t.commit({}, { remove: ['src/old.js'] });
  assert.match(t.selfcheck().stdout, /changes behavior files \(src\/old\.js\)/);
});

test('documentation, styles and tests alone are not behavior files', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: the README says it', '- AC-2 [demo]: the card has room'] });
  t.commit({ 'README.md': '# cards\nnow with docs\n', 'docs/guide.rst': 'x\n', 'public/card.css': 'a{}\n', 'public/a.scss': 'a{}\n', 'public/a.sass': 'a\n', 'public/a.less': 'a{}\n', 'test/x.test.js': '// helper\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
});

test('checks.docs_paths [] means markdown is a behavior file: a prompt is not documentation for a team that says so', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: the prompt says it'], config: { checks: { docs_paths: [] } } });
  t.commit({ 'README.md': '# cards\nnow with docs\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /changes behavior files \(README\.md\)/);
});

test('a configured docs_paths replaces the default for the guard; unset keeps the default', () => {
  const only = setup({ acs: ['- AC-1 [inspect]: x'], config: { checks: { docs_paths: ['notes/**/*.md'] } } });
  only.commit({ 'notes/a.md': 'x\n', 'README.md': 'y\n' });
  assert.match(only.selfcheck().stdout, /changes behavior files \(README\.md\)/);
  const none = setup({ acs: ['- AC-1 [inspect]: x'] });
  none.commit({ 'README.md': 'y\n', 'docs/a/b.md': 'z\n' });
  assert.equal(none.selfcheck().status, 0);
});

test('tooling, manifest and lock files alone are not behavior files', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: the dependency is bumped'] });
  t.commit({
    'package.json': '{}\n', 'packages/web/package.json': '{}\n', 'tsconfig.base.json': '{}\n', 'jsconfig.json': '{}\n', 'pyproject.toml': 'a = 1\n', 'go.mod': 'module x\n', 'Cargo.toml': 'a = 1\n',
    'Gemfile': 'x\n', 'pom.xml': '<p/>\n', 'build.gradle': 'x\n', 'build.gradle.kts': 'x\n', 'settings.gradle': 'x\n', 'settings.gradle.kts': 'x\n', 'requirements-dev.txt': 'x\n', 'Pipfile': 'x\n',
    'package-lock.json': '{}\n', 'npm-shrinkwrap.json': '{}\n', 'yarn.lock': 'x\n', 'pnpm-lock.yaml': 'x: 1\n', 'go.sum': 'x\n', 'Cargo.lock': 'x\n', 'poetry.lock': 'x\n', 'Pipfile.lock': '{}\n', 'Gemfile.lock': 'x\n', 'composer.lock': '{}\n',
    '.eslintrc.cjs': 'x\n', '.eslintrc': '{}\n', 'eslint.config.mjs': 'x\n', '.prettierrc': '{}\n', '.prettierrc.json': '{}\n', 'prettier.config.js': 'x\n', '.editorconfig': 'root = true\n', '.npmrc': 'a=1\n', '.nvmrc': '22\n',
    '.node-version': '22\n', '.python-version': '3\n', '.ruby-version': '3\n', '.tool-versions': 'node 22\n', '.gitignore': 'x\n', '.gitattributes': 'x\n', '.dockerignore': 'x\n', 'renovate.json': '{}\n',
    '.github/workflows/ci.yml': 'a: 1\n', '.gitlab-ci.yml': 'a: 1\n', '.circleci/config.yml': 'a: 1\n',
  });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
});

test('app config and data are behavior files: they need a [test] criterion', () => {
  for (const file of ['data/products.json', 'i18n/en.json', 'config/app.yaml', 'openapi.yaml', 'charts/web/values.yaml', '.env', '.env.production', 'settings.toml', 'app.properties', 'deploy/app.conf', 'src/.hidden', 'locales/es.JSON']) {
    const t = setup({ acs: ['- AC-1 [inspect]: the value is 50'] });
    t.commit({ [file]: 'a: 1\n' });
    const res = t.selfcheck();
    assert.equal(res.status, 0, file);
    assert.match(res.stdout, /selfcheck: warning: /);
    assert.match(res.stdout, new RegExp(`changes behavior files \\(${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`), file);
  }
});

test('config plus code still needs a [test] criterion, and the message names only the code', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: the default page size is 50'] });
  t.commit({ 'package.json': '{}\n', 'src/card.js': 'export {};\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /changes behavior files \(src\/card\.js\) but no criterion is \[test\]/);
  assert.doesNotMatch(res.stdout, /behavior files \([^)]*package\.json/);
});

test('risk high keeps strict TDD even for a config-only change', () => {
  const t = setup({ risk: 'high', acs: ['- AC-1 [inspect]: the flag defaults to off'] });
  t.commit({ 'package.json': '{}\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 is \[inspect\] but the risk is high/);
});

test('a branch with no change at all passes the behavior rule', () => {
  const t = setup({ acs: ['- AC-1 [inspect]: b'] });
  const res = t.selfcheck();
  assert.doesNotMatch(res.stdout, /warning: /, 'the behavior rule says nothing');
  assert.match(res.stdout, /selfcheck: no new commits since the base/, 'the only finding is the empty round');
});

test('lane xs: the criteria of intake ## Scope carry methods the same way', () => {
  const t = setup({ lane: 'xs', acs: ['- AC-1 [test]: a', '- AC-2 [inspect]: b'] });
  t.commit({ 'src/card.js': 'export {};\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test.*it is a \[test\] criterion/);
  assert.doesNotMatch(res.stdout, /AC-2/);
});

// --- the criteria are read only under `## Acceptance criteria` ------------------------------------------------------------------

// Job 333: the Assumptions bullet looks like an untagged AC-1, and comes before the real definitions.
const JOB_333 = '# Spec: cards\n\n## Assumptions\n- **AC-1 y AC-2 son `[demo]` por decisi\u00f3n del desarrollador en la revisi\u00f3n del spec.** Su evidencia es la captura.\n\n'
  + '## Acceptance criteria\n- AC-1 [demo]: Given a card, then it has room\n- AC-2 [demo]: Given a card, then it is rounded\n- AC-3 [test]: Given x, then y\n';

test('a bullet outside Acceptance criteria that names AC-1 does not make it a test criterion (job 333)', () => {
  const t = setup({ specText: JOB_333 });
  t.commit({ 'src/card.js': 'export {};\n', 'test/card.test.js': "test('AC-3: y', () => {});\n", 'public/card.css': '.card{padding:8px}\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.equal(res.stdout.trim(), 'selfcheck: ok');
});

test('a legacy spec with no Acceptance criteria section still reads its criteria from the whole text', () => {
  const t = setup({ specText: '# Spec: cards\n\n- AC-1: a\n- AC-2 [demo]: b\n' });
  t.commit({ 'src/card.js': 'export {};\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test.*it is a \[test\] criterion/);
  assert.doesNotMatch(res.stdout, /AC-2 has no test/);
});
