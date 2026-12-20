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
// `read-only-bash --by-stage` is the job worker's form: the worker also builds, so the shell is read-only only while the
// job's stage in job.json (read now, from the job named in the agent's transcript) is intake or spec; at build it is free
// (guard-tests and protect-tests still apply). When the stage cannot be read the hook allows: the spec and intake roles still forbid writes.
// Codex has no hooks: the role text is its only guard.
import { readFileSync } from 'node:fs';

import { folders } from './ensure-output.js';
import { simpleCommands } from './guard-tests.js';
import { READ_ONLY_STAGES, jobStageOf, workerStageOf } from './job-stage.js';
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
/**
 * Long options that write a file or run a program (git --output, git grep --open-files-in-pager, git diff --ext-diff
 * and --textconv, rg --pre, sort --output and --compress-program). git, sort and sed accept any unambiguous prefix of a
 * long option (`--op` is `--open-files-in-pager`), so a prefix of one of these names is refused too.
 */
const WRITE_LONG_OPTIONS = ['output', 'open-files-in-pager', 'ext-diff', 'textconv', 'pre', 'compress-program'];
const writesOrRuns = (arg) => {
  if (arg.startsWith('-O')) return true; // git grep -O[<pager>]
  const m = /^--([^=]+)/.exec(arg);
  return !!m && WRITE_LONG_OPTIONS.some((name) => name.startsWith(m[1]));
};
/** Programs whose `-o <file>` writes a file. */
const DASH_O_WRITES = new Set(['sort', 'tree']);
/** sed short options that take no value and only change how it reads or prints: -n -E -r -s -u -z. */
const SED_FLAGS = new Set([...'nErsuz']);
/** sed long options that take no value and only read; any unambiguous prefix of one is accepted, as sed does. */
const SED_LONG_FLAGS = ['quiet', 'silent', 'regexp-extended', 'separate', 'unbuffered', 'null-data', 'zero-terminated', 'posix', 'debug', 'sandbox', 'help', 'version'];
/** sed commands that only read or print: p P d D q Q n N l = and the hold space h H g G x. */
const SED_READ_COMMANDS = new Set([...'pPdDqQnNl=hHgGx']);
const SAFE_TARGET = /^\/dev\/(null|stdout|stderr)$|^&\d$/;

/**
 * The scripts of a sed command line, or the reason it is not a read. Fails closed: an option it does not know is
 * refused, because sed has options that write (-i), run a script file (-f), or take a value it would misread.
 */
function sedScripts(args) {
  const scripts = [];
  let positional = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { if (!scripts.length && positional === null) positional = args[i + 1] ?? ''; break; }
    if (a.startsWith('--')) {
      const [name, value] = a.slice(2).split(/=(.*)/s);
      if (name && 'expression'.startsWith(name)) { scripts.push(value ?? args[++i] ?? ''); continue; }
      if (name && 'in-place'.startsWith(name)) return { problem: '`sed -i` edits a file' };
      if (name && 'file'.startsWith(name)) return { problem: '`sed -f` runs a script file' };
      if (name && value === undefined && SED_LONG_FLAGS.some((flag) => flag.startsWith(name))) continue;
      return { problem: `\`sed ${a}\` is an option that is not a read` };
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const ch = a[k];
        if (SED_FLAGS.has(ch)) continue;
        if (ch === 'e') { scripts.push(k + 1 < a.length ? a.slice(k + 1) : args[++i] ?? ''); break; }
        if (ch === 'i') return { problem: '`sed -i` edits a file' };
        if (ch === 'f') return { problem: '`sed -f` runs a script file' };
        return { problem: `\`sed -${ch}\` is an option that is not a read` };
      }
      continue;
    }
    if (positional === null) positional = a;
  }
  if (!scripts.length && positional !== null) scripts.push(positional);
  return { scripts };
}

/**
 * Whether a sed script only reads: addresses (numbers, $, first~step, +N, /re/ and \cREc with I or M), ranges, !,
 * braces, the read commands above, and s/// or y/// whose flags are g, p, i, I, m, M or a number. Anything else is
 * refused, among them w, W, e, r, R, a, i, c, labels and the s flags w and e, however they are spaced.
 */
function sedScriptReads(script) {
  const s = String(script);
  // The index after the delimiter that closes the field opened at s[open], or -1. A backslash escapes the next char.
  const close = (open) => {
    const d = s[open];
    if (d === undefined || d === '\\' || d === '\n') return -1;
    for (let j = open + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === d) return j + 1;
    }
    return -1;
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/[\s;{}!,0-9$~+]/.test(c) || SED_READ_COMMANDS.has(c)) { i++; continue; }
    if (c === '/' || c === '\\') {
      i = close(c === '/' ? i : i + 1);
      if (i < 0) return false;
      while (s[i] === 'I' || s[i] === 'M') i++;
      continue;
    }
    if (c === 's' || c === 'y') {
      const afterPattern = close(i + 1);
      if (afterPattern < 0) return false;
      i = close(afterPattern - 1);
      if (i < 0) return false;
      if (c === 's') while (i < s.length && /[gpiImM0-9]/.test(s[i])) i++;
      continue;
    }
    return false;
  }
  return true;
}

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
  if (base !== 'sed' && args.some(writesOrRuns)) return `\`${base}\` with an option that writes or runs something`;
  if (DASH_O_WRITES.has(base) && args.some((a) => /^-[a-zA-Z]*o/.test(a))) return `\`${base} -o\` writes a file`;
  if (base === 'find' && args.some((a) => FIND_ACTIONS.test(a))) return '`find` with an action that runs or writes (-exec, -delete, -fprint ...)';
  if (base === 'sed') {
    const { problem, scripts } = sedScripts(args);
    if (problem) return problem;
    if (!scripts.every(sedScriptReads)) return 'a `sed` script that writes or runs, or is not only reads (allowed: addresses, p, d, q, n, l, =, s/// and y/// without the w or e flag)';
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

/** True when the worker's job is at a stage where it must not write (intake or spec); false when it builds or the stage is unknown. */
export function workerReadOnlyNow(input) {
  const transcript = typeof input?.agent_transcript_path === 'string' ? input.agent_transcript_path : input?.transcript_path;
  const job = typeof transcript === 'string' ? folders(transcript).job : undefined;
  const stage = job ? workerStageOf(jobStageOf(job)) : null;
  return stage !== null && READ_ONLY_STAGES.includes(stage);
}

function main(args = process.argv.slice(2)) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stderr.write(`${reasonFor('the hook input is not JSON')}\n`);
    return 2;
  }
  if (args.includes('--by-stage') && !workerReadOnlyNow(input)) return 0;
  const verdict = decide(input);
  if (verdict.deny) {
    process.stderr.write(`${verdict.deny}\n`);
    return 2;
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
