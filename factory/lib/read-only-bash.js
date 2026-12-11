// factory/bin/read-only-bash: the PreToolUse hook for Bash of the agents that only read code (the spec writer).
// They get a shell to explore a repository fast (git grep, git log, ls, rg ...), never to change it. A command is
// allowed only when every simple command in it is on the read-only list below; anything else is refused:
//   - a program that is not on the list (an editor, a package manager, node, python, rm, mv, curl ...),
//   - a git subcommand that is not a read (commit, checkout, switch, reset, stash, push, fetch, config ...),
//   - an option that writes or runs something (`find -exec`, `find -delete`, `sed -i`, `git grep --open-files-in-pager`, `--output`),
//   - an output redirection to a file (`> file`, `>> file`, `&> file`, `tee`); `2>&1` and `> /dev/null` are fine,
//   - command or process substitution (`$( )`, backquotes, `<( )`, `>( )`), which could hide any command.
// It refuses like guard-tests does: exit 2 with the reason on stderr; exit 0 allows. Unlike guard-tests it fails
// closed: input it cannot read is refused, because the whole point is that the agent cannot write.
// Codex has no hooks: the role text is its only guard.
import { readFileSync } from 'node:fs';

import { simpleCommands } from './guard-tests.js';
import { isMain } from './util.js';

/** Programs that only read. */
const PROGRAMS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'tree', 'file', 'stat', 'du', 'pwd',
  'echo', 'printf', 'sort', 'uniq', 'cut', 'tr', 'nl', 'diff', 'cmp', 'basename', 'dirname', 'realpath', 'readlink',
  'jq', 'sed', 'column', 'true', 'test', '[', 'which', 'type', 'cd', 'git',
]);

/** git subcommands that only read. */
const GIT_READS = new Set([
  'grep', 'log', 'show', 'diff', 'ls-files', 'ls-tree', 'blame', 'status', 'rev-parse', 'rev-list', 'cat-file',
  'shortlog', 'describe', 'merge-base', 'name-rev', 'for-each-ref', 'show-ref', 'whatchanged',
]);

/** git options before the subcommand that take a separate value. `-c` is refused: a config value can run a program. */
const GIT_VALUE_OPTIONS = new Set(['-C', '--git-dir', '--work-tree', '--namespace']);

const FIND_ACTIONS = /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
const WRITE_OPTIONS = /^(--output(=|$)|--open-files-in-pager|-O|--ext-diff$|--textconv$|--pre(=|$))/;
/** Programs whose `-o <file>` writes a file. */
const DASH_O_WRITES = new Set(['sort', 'tree']);
const SED_IN_PLACE = /^(-i|--in-place)|^-[a-zA-Z]*i/;
// A sed script command that writes or runs: `w file`, `W file`, `e`, or an `s///` flag w or e.
const SED_WRITE_SCRIPT = /(^|[;\s{}])[wWe](\s|$)|\/[gpIiMm0-9]*[we](\s|$|;)/;
const SAFE_TARGET = /^\/dev\/(null|stdout|stderr)$|^&\d$/;

/** The reason a raw command text cannot run, before it is split: substitutions and output redirections. */
function rawProblem(text) {
  const s = String(text);
  if (/\$\(|`|<\(|>\(/.test(s)) return 'command or process substitution (`$( )`, backquotes, `<( )`) is not allowed';
  // Output redirections outside quotes: strip quoted strings, then look for >, >> or &> to anything but /dev/null or &N.
  const bare = s.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');
  for (const m of bare.matchAll(/(\d*|&)>>?\s*(&?[^\s;|&<>()]*)/g)) {
    if (!SAFE_TARGET.test(m[2])) return `the output redirection \`${m[0].trim()}\` writes a file`;
  }
  return null;
}

/** The first token that is not a VAR=value assignment, and the rest. */
function program(tokens) {
  return tokens.filter((t) => !/^(\d*|&)(>>?|<)/.test(t));
}

/** Why a simple command is not a read, or null. */
function commandProblem(tokens) {
  const words = program(tokens);
  if (!words.length) return null;
  const [name, ...args] = words;
  // VAR=value in front of a command can point git or a pager at another program (GIT_EXTERNAL_DIFF, PAGER ...).
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(name)) return 'an environment assignment in front of a command';
  const base = name.split('/').pop();
  if (!PROGRAMS.has(base)) return `\`${base}\` is not a read-only command`;
  if (args.some((a) => WRITE_OPTIONS.test(a))) return `\`${base}\` with an option that writes or runs something`;
  if (DASH_O_WRITES.has(base) && args.some((a) => /^-[a-zA-Z]*o/.test(a))) return `\`${base} -o\` writes a file`;
  if (base === 'find' && args.some((a) => FIND_ACTIONS.test(a))) return '`find` with an action that runs or writes (-exec, -delete, -fprint ...)';
  if (base === 'sed') {
    if (args.some((a) => SED_IN_PLACE.test(a))) return '`sed -i` edits a file';
    const scripts = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-e' || args[i] === '--expression') scripts.push(args[++i] ?? '');
      else if (args[i].startsWith('--expression=')) scripts.push(args[i].slice(13));
      else if (args[i] === '-f' || args[i] === '--file') return '`sed -f` runs a script file';
    }
    if (!scripts.length) { const first = args.find((a) => !a.startsWith('-')); if (first !== undefined) scripts.push(first); }
    if (scripts.some((sc) => SED_WRITE_SCRIPT.test(sc))) return 'a `sed` script that writes or runs (w, W, e)';
  }
  if (base === 'git') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += GIT_VALUE_OPTIONS.has(args[i]) ? 2 : 1;
    const sub = args[i];
    if (!sub) return null; // `git --version`
    if (!GIT_READS.has(sub)) return `\`git ${sub}\` is not a read`;
  }
  return null;
}

/** The read-only verdict for a Bash command text: { deny } or { allow: true }. */
export function verdictFor(command) {
  const raw = rawProblem(command);
  if (raw) return { deny: reasonFor(raw) };
  for (const tokens of simpleCommands(command)) {
    if (tokens.some((t) => t === 'tee' || t.endsWith('/tee'))) return { deny: reasonFor('`tee` writes a file') };
    const problem = commandProblem(tokens);
    if (problem) return { deny: reasonFor(problem) };
  }
  return { allow: true };
}

export const reasonFor = (why) => `read-only-bash: refused: ${why}. This shell is for reading the code only (git grep, git log, git show, ls, rg, find, cat, head, sed -n); write your file with the Write tool.`;

/** The hook decision for the PreToolUse input: { deny } or { allow }. */
export function decide(input) {
  if (input?.tool_name && input.tool_name !== 'Bash') return { allow: true };
  const command = input?.tool_input?.command;
  if (typeof command !== 'string') return { deny: reasonFor('the hook got no command to check') };
  return verdictFor(command);
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stderr.write(`${reasonFor('the hook input is not JSON')}\n`);
    return 2;
  }
  const verdict = decide(input);
  if (verdict.deny) {
    process.stderr.write(`${verdict.deny}\n`);
    return 2;
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
