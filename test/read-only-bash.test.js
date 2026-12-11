// factory/bin/read-only-bash: the spec writer's PreToolUse Bash hook. The shell is for reading the code, so a command
// is allowed only when every part of it is a read; anything that writes, installs or runs something is refused
// (exit 2 + reason on stderr), and input the hook cannot read is refused too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verdictFor } from '../factory/lib/read-only-bash.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/read-only-bash');
const run = (input) => spawnSync('sh', [hook], { input, encoding: 'utf8' });
const bash = (command) => JSON.stringify({ tool_name: 'Bash', tool_input: { command } });

const READS = [
  'git grep -n "exportCsv" -- src',
  'git log --oneline -20 -- src/reports',
  'git show HEAD~1:src/app.js | head -40',
  'git -C ../api ls-files | grep routes',
  'git diff origin/main...HEAD --stat',
  'ls -la src/reports && wc -l src/reports/*.js',
  'rg -n "TODO" src 2>/dev/null | head',
  'find src -name "*.test.js" -newer package.json',
  'sed -n 10,40p src/server.js',
  "sed -n '/export function/p' src/app.js",
  'cat factory/project.md',
  'grep -rn "router" src > /dev/null 2>&1; echo $?',
  'cd src && ls',
  'git --version',
];

const WRITES = [
  ['rm -rf src', /`rm` is not a read-only command/],
  ['echo x > src/app.js', /redirection/],
  ['cat a >> b', /redirection/],
  ['ls &> out.txt', /redirection/],
  ['git grep foo | tee out.txt', /tee/],
  ['sed -i s/a/b/ src/app.js', /sed -i/],
  ['sed -n "s/a/b/w out" src/app.js', /writes or runs/],
  ['sed -f script.sed src/app.js', /sed -f/],
  ['find . -name "*.js" -delete', /find/],
  ['find . -exec rm {} ;', /find/],
  ['git commit -am x', /git commit/],
  ['git checkout main', /git checkout/],
  ['git -c core.pager=sh log', /git/],
  ['git log --output=out.txt', /option that writes/],
  ['git grep -O vim foo', /option that writes/],
  ['git diff --ext-diff', /option that writes/],
  ['rg --pre ./run.sh foo', /option that writes/],
  ['sort -o out.txt in.txt', /sort -o/],
  ['GIT_EXTERNAL_DIFF=./x git diff', /environment assignment/],
  ['ls $(rm -rf src)', /substitution/],
  ['ls `rm -rf src`', /substitution/],
  ['diff <(ls a) <(ls b)', /substitution/],
  ['npm install', /`npm` is not a read-only command/],
  ['node -e "require(\'fs\').writeFileSync(\'x\', \'\')"', /`node` is not a read-only command/],
  ['ls && touch x', /`touch` is not a read-only command/],
  ['(cd src; mv a b)', /`mv` is not a read-only command/],
  ['curl https://example.com', /`curl` is not a read-only command/],
];

test('read commands are allowed, alone or chained', () => {
  for (const command of READS) assert.deepEqual(verdictFor(command), { allow: true }, command);
});

test('a command that writes, installs, runs or hides a command is refused, naming why', () => {
  for (const [command, reason] of WRITES) {
    const verdict = verdictFor(command);
    assert.ok(verdict.deny, `${command} must be refused`);
    assert.match(verdict.deny, reason, command);
    assert.match(verdict.deny, /^read-only-bash: refused: /, command);
  }
});

test('the hook exits 0 for a read and 2 with the reason on stderr for a write', () => {
  const ok = run(bash('git grep -n foo'));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stderr, '');
  const no = run(bash('rm -rf src'));
  assert.equal(no.status, 2);
  assert.match(no.stderr, /^read-only-bash: refused: `rm` is not a read-only command/);
});

test('it fails closed: input that is not JSON, or a Bash call with no command, is refused', () => {
  const bad = run('not json');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not JSON/);
  const empty = run(JSON.stringify({ tool_name: 'Bash', tool_input: {} }));
  assert.equal(empty.status, 2);
});

test('the generated Claude spec writer has Bash with the read-only hook; Codex profiles carry no hooks', () => {
  const spec = readFileSync(join(repo, '.claude/agents/eminzo-spec-writer.md'), 'utf8');
  assert.match(spec, /^tools: Read, Grep, Glob, Bash, Write$/m);
  assert.match(spec, /PreToolUse:\n {4}- matcher: Bash\n {6}hooks:\n {8}- type: command\n {10}command: '"\$CLAUDE_PROJECT_DIR"\/factory\/bin\/read-only-bash'/);
  for (const f of readdirSync(join(repo, '.claude/agents')).filter((f) => f !== 'eminzo-spec-writer.md')) {
    assert.doesNotMatch(readFileSync(join(repo, '.claude/agents', f), 'utf8'), /read-only-bash/, f);
  }
  for (const f of readdirSync(join(repo, '.codex/agents'))) assert.doesNotMatch(readFileSync(join(repo, '.codex/agents', f), 'utf8'), /read-only-bash/, f);
});
