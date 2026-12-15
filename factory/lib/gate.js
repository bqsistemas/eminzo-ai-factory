// factory/bin/gate <job-id> [--out <file>]: the deterministic gate. Runs the MAIN
// checkout's factory/checks.sh inside the job's worktree (never the worktree's own
// copy), fails if the branch modified, deleted or renamed a protected test or left
// uncommitted changes, and writes round-N/checks.md plus round-N/context.md for the
// reviewers. Exit 0 on PASS, 1 on FAIL.
// A repository whose branch changes only documentation (docs-paths.js) does not run its checks: its report says
// `Checks skipped: only documentation changed (<n> files)` and lists them, and it still passes the protected-test and
// uncommitted-changes rules. A job that fixes the base, an empty diff and a repository with no way to run tests are never skipped.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { checksInputs, headSha, mergeBase } from './check-stamp.js';
import { diffEntries } from './diff.js';
import { docsGlobs, docsOnly } from './docs-paths.js';
import { ChecksBusy, holderSentence, slotOptions, withChecksSlot } from './checks-lock.js';
import { withImplied } from './intake.js';
import { isMultiRepo, jobRepos } from '../job-repos.js';
import { generatedChecks, nameSlug, repoBase, reportFile, writeRepoChecks } from './repos.js';
import { medianGateSpan } from './gate-runs.js';
import { projectMapLines, projectMapStatus } from './project-map.js';
import { LOG_LINES, busySentence, capLog, durationLine, engineLines, firstDurationLine, flakyLine, formatSpan, gateExtras, loadLine, loadPerCore, firstRunLine, minutesWord, summarySentence, table, timedOutLine } from './report.js';
import { recentLocalJobs } from './metrics.js';
import { roundContext } from './round-context.js';
import { selfcheckFindings } from './selfcheck.js';
import { visualStatus } from './visual-analysis.js';
import { Usage, baseRef, engineDir, factoryRoot, isMain, jobDir, engineVersion, loadConfig, readText, run, runCli, tail, writeAtomic } from './util.js';

function visualLines(visual) {
  const label = visual.status === 'ERROR' ? 'ERROR (not blocking)' : visual.status;
  return [`Visual check: ${label}`, ...(visual.reason && visual.status !== 'PASS' && visual.status !== 'FAIL' ? [`Visual reason: ${visual.reason}`] : [])];
}

/** The `Reason:` line of a visual.md, or ''. */
function visualReason(text) {
  const m = /^Reason: (.*)$/m.exec(text ?? '');
  return m ? m[1].trim() : '';
}

/**
 * The visual check for a ui job whose repo declares config.visual: the engine's bin/visual (the
 * main checkout's factory/bin/visual, or the installed CLI's) writes visual.md next to the checks report. Only `VISUAL: FAIL` blocks.
 * `ERROR` (and a runner that crashes, times out or writes no valid report) is an environment
 * problem the builder cannot fix: it is reported and passes.
 * @returns {{status: string, text: string, reason: string}|null} null when the check does not apply
 */
export function runVisualCheck(root, config, job, checksFile) {
  const surfaces = job.intake?.surfaces;
  if (!config.visual || !Array.isArray(surfaces) || !withImplied(surfaces).includes('ui')) return null;
  const file = join(dirname(checksFile), 'visual.md');
  mkdirSync(dirname(file), { recursive: true });
  rmSync(file, { force: true }); // a stale report must never decide this run
  const budget = Number.isInteger(config.visual.budget_ms) ? config.visual.budget_ms : 120000;
  const readyWait = Number.isInteger(config.visual.ready_timeout_ms) ? config.visual.ready_timeout_ms : 30000;
  const env = { ...process.env, FACTORY_ROOT: root };
  delete env.NODE_TEST_CONTEXT;
  const res = run('sh', [join(engineDir(root), 'bin', 'visual'), job.id, '--out', file], { cwd: root, env, timeout: budget + readyWait + 60000 });
  const text = readText(file);
  const status = visualStatus(text);
  if (status && (status === 'FAIL' || res.status === 0)) return { status, text, reason: visualReason(text) };
  const detail = tail(`${res.stderr ?? ''}${res.error ? `\n${res.error.message}` : ''}` || `exit ${res.status}`, 20);
  const reason = `the visual runner produced no usable report (exit ${res.status}): ${detail.replace(/\s+/g, ' ')}`.slice(0, 600);
  return { status: 'ERROR', text: `VISUAL: ERROR\n\nReason: ${reason}\n`, reason };
}

// Secrets of the machine that the checks of another repository, the prepare step and the base check must not inherit. Registry tokens
// such as NPM_TOKEN stay: an install may need them. Dropping variables is defense in depth only: a script that runs on this machine
// can still read the credential files of the user (`~/.aws`, `~/.config/gh`, the keychain), so the checks of a repository you do not
// trust do not belong here.
export const SECRET_ENV = [
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'FACTORY_DISCORD_WEBHOOK_URL',
  'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'AZURE_CLIENT_SECRET',
];

/** `checks.nice` when it is not set (or not valid): the checks run a little behind the person's own work. */
export const DEFAULT_NICE = 10;

/** `checks.nice`: an integer from 0 to 19 (0 = off), else `DEFAULT_NICE`. Like the other `checks.*` keys, a bad value is ignored, never fatal. */
export function checksNice(config) {
  const n = config?.checks?.nice;
  return Number.isInteger(n) && n >= 0 && n <= 19 ? n : DEFAULT_NICE;
}

let niceBinary; // is there a `nice` to wrap with? Looked up once per process.
const hasNice = () => (niceBinary ??= process.platform !== 'win32' && run('nice', ['-n', '0', 'true']).status === 0);

/**
 * The command that runs the checks shell: `sh <args>`, behind `nice -n <nice>` when the niceness is above 0, the platform has `nice`
 * (never win32) and the binary is there. Otherwise exactly `sh <args>`. `nice` execs its command, so the pid a `pidFile` records is
 * still the shell's, and every child of the checks inherits the priority.
 */
export function checksCommand(args, { nice = DEFAULT_NICE, platform = process.platform, niceAvailable = hasNice() } = {}) {
  if (nice > 0 && platform !== 'win32' && niceAvailable) return { cmd: 'nice', args: ['-n', String(nice), 'sh', ...args] };
  return { cmd: 'sh', args };
}

/** `checks.confirm_failures`: true unless it is exactly `false`. A failed gate is run once more before it counts; any other value is ignored. */
export const confirmFailures = (config) => config?.checks?.confirm_failures !== false;

/**
 * `checks.gate_timeout_minutes`: how long the checks of one gate run may take before they are stopped; a positive number (fractions
 * allowed), else null = no limit. Opt-in: a suite that is legitimately long must not start failing because of a default.
 */
export function gateTimeoutMinutes(config) {
  const minutes = config?.checks?.gate_timeout_minutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes : null;
}

/** `checks.own_tmpdir`: true only when it is exactly `true`. Off by default: tools such as Jest keep their cache under the temp folder, so a fresh one per run makes every gate start cold. */
export const ownTmpdir = (config) => config?.checks?.own_tmpdir === true;

const isSha = (v) => typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);

/**
 * Runs <root>/factory/checks.sh with `cwd` as the working folder; stdout and stderr interleaved.
 * With `pidFile`, the shell writes its PID there first (the same process then runs checks.sh), so a
 * caller can tell whether checks it started are still running after it died.
 * The checks see FACTORY_CHECK_MODE: `full` unless the caller passes mode `focused` together with
 * `changedFiles` (the absolute path of a file listing the changed paths, one per line), which
 * becomes FACTORY_CHANGED_FILES. Whatever the environment already holds for either variable is
 * dropped.
 * `scope` says what the job touched, for a checks.sh that checks only that: `scope.base` (the commit
 * the job's branch left the base at) becomes FACTORY_BASE and `scope.head` (the commit under test)
 * becomes FACTORY_HEAD. Each is set only from a full-length hex sha; inherited values are always
 * dropped, and without a scope every project is checked.
 * The run is niced (`checks.nice`, default 10, 0 = off; see `checksCommand`), whoever launches it.
 * With `checks.own_tmpdir` the checks get a short folder of their own as TMPDIR, TMP and TEMP, removed when the run ends (also when it fails or
 * times out), so tests that leak temp files do not fill the machine's temp folder. The name stays short: unix socket paths have a length limit.
 * With `trace` the script runs under `sh -x` with the prefix `+[factory] `, so the base check can name
 * the command that failed (display text only; the trace is on stderr, merged into `output`).
 * `script` is the checks script to run instead of <root>/factory/checks.sh (the generated one of a repository that has no factory), and
 * `root` is the value of FACTORY_ROOT for the checks (the checkout of a related repository that has a factory).
 * `timeoutMs` (SIGKILL when it runs out), `dropEnv` (names to remove) and `dropFactoryEnv` (every FACTORY_* but FACTORY_ROOT) are for the
 * base check, which runs unattended on a machine that holds secrets.
 * @returns {{code: number, output: string, signal: string|null, failedToStart: boolean, timedOut: boolean}} `code` is 1 when
 *   the shell has no exit status (a signal, or it did not start); the base check tells those apart.
 */
export function runChecks(root, cwd, { pidFile, mode = 'full', changedFiles, scope, trace = false, timeoutMs, dropEnv = [], dropFactoryEnv = false, script: checksScript, root: factoryRoot } = {}) {
  const env = { ...process.env };
  for (const name of dropEnv) delete env[name];
  if (dropFactoryEnv) for (const name of Object.keys(env)) if (name.startsWith('FACTORY_') && name !== 'FACTORY_ROOT') delete env[name];
  if (typeof factoryRoot === 'string' && factoryRoot !== '') env.FACTORY_ROOT = factoryRoot;
  delete env.NODE_TEST_CONTEXT; // a gate started from a test run must not report into it
  env.EMINZO_CHECKS_LOCK = 'off'; // a gate or base check that checks.sh itself starts must not wait for the slot its parent holds
  delete env.FACTORY_CHANGED_FILES;
  delete env.FACTORY_BASE;
  delete env.FACTORY_HEAD;
  if (isSha(scope?.base)) env.FACTORY_BASE = scope.base;
  if (isSha(scope?.head)) env.FACTORY_HEAD = scope.head;
  const focused = mode === 'focused' && typeof changedFiles === 'string';
  env.FACTORY_CHECK_MODE = focused ? 'focused' : 'full';
  if (focused) env.FACTORY_CHANGED_FILES = changedFiles;
  if (trace) env.PS4 = '+[factory] ';
  const sh = trace ? 'sh -x' : 'sh';
  const shell = pidFile ? `printf "%s\n" "$$" > "$1"; exec ${sh} "$0" 2>&1` : `exec ${sh} "$0" 2>&1`;
  // Only a caller that passes a timeout gets one (the base check): the gate's own and the nudge's behavior do not change.
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeout: timeoutMs, killSignal: 'SIGKILL' } : {};
  let nice = DEFAULT_NICE;
  let own = false;
  try {
    const config = loadConfig(root);
    nice = checksNice(config);
    own = ownTmpdir(config);
  } catch { /* no readable config: the defaults */ }
  let tmp = null;
  if (own) {
    try {
      tmp = mkdtempSync(join(tmpdir(), 'eg-'));
      env.TMPDIR = env.TMP = env.TEMP = tmp;
    } catch { /* cannot create it: the checks keep the machine's temp folder */ }
  }
  const { cmd, args } = checksCommand(['-c', shell, checksScript ?? join(root, 'factory/checks.sh'), ...(pidFile ? [pidFile] : [])], { nice });
  let res;
  try {
    res = run(cmd, args, { cwd, env, ...limit });
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  const output = `${res.stdout ?? ''}${res.error ? `\n${res.error.message}` : ''}`;
  const timedOut = res.error?.code === 'ETIMEDOUT';
  return { code: res.status ?? 1, output, signal: res.signal ?? null, failedToStart: Boolean(res.error) && !timedOut, timedOut };
}

/** Protected test paths the branch changed since it left `base`, or an error. */
export function protectedChanges(worktree, base, protectedTests) {
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd: worktree });
  if (mb.status !== 0) return { error: `git merge-base ${base} HEAD failed: ${(mb.stderr || mb.error?.message || '').trim()}`, paths: [] };
  const diff = run('git', ['diff', '--name-status', mb.stdout.trim(), 'HEAD'], { cwd: worktree });
  if (diff.status !== 0) return { error: `git diff failed: ${(diff.stderr || '').trim()}`, paths: [] };
  const guarded = new Set(protectedTests);
  const paths = [];
  for (const line of diff.stdout.split('\n')) {
    const [status, path] = line.split('\t');
    if (status && /^[MDRT]/.test(status) && guarded.has(path)) paths.push(`${status[0]} ${path}`);
  }
  return { error: null, paths };
}

/** Uncommitted or untracked (not ignored) paths: the checks would test a tree the branch doesn't hold. */
export function uncommitted(worktree) {
  const res = run('git', ['status', '--porcelain'], { cwd: worktree });
  if (res.status !== 0) return [`git status failed: ${(res.stderr || res.error?.message || '').trim()}`];
  return res.stdout.split('\n').filter(Boolean).map((line) => `uncommitted: ${line.slice(3)}`);
}

/** `gate` exits with this when the checks slot stayed busy: nothing ran, the job did not move, the next pass tries again. */
export const EXIT_WAITING = 4;

/**
 * What one gate pass checks: a repository of the job. `main` is the job's own repository (its factory/checks.sh from <root>, its protected
 * tests and visual check); a related repository runs the checks.sh of its checkout when it has a factory, else a script generated from
 * its worktree, and has no visual check and no protected tests of this factory.
 */
function targetOf(root, config, job, entry) {
  const multi = isMultiRepo(job);
  if (entry.main || !multi) {
    const { base } = multi ? repoBase(config, entry) : baseRef(config);
    return { main: true, name: entry.name ?? null, slug: entry.slug ?? null, worktree: job.worktree, base, kind: 'factory', checksRoot: root, protectedTests: config.protected_tests ?? [], docsConfig: config };
  }
  const { base } = repoBase(config, entry);
  if (entry.factory === 'installed') {
    let protectedTests = [];
    let configError = null;
    let docsConfig = { checks: { docs_paths: [] } }; // a config that cannot be read never skips anything
    try {
      const own = loadConfig(entry.checkout);
      protectedTests = own.protected_tests ?? [];
      docsConfig = own; // the repository's own factory decides what is documentation there
    } catch (err) { configError = `the factory config of ${entry.checkout} cannot be read (${String(err.message).split('\n')[0]})`; }
    return { main: false, name: entry.name, slug: entry.slug, worktree: entry.worktree, base, kind: 'factory', checksRoot: entry.checkout, protectedTests, configError, docsConfig };
  }
  const generated = generatedChecks(entry.worktree);
  return { main: false, name: entry.name, slug: entry.slug, worktree: entry.worktree, base, kind: generated.verification === 'none' ? 'none' : 'generated', checksRoot: root, generated, protectedTests: [], docsConfig: config };
}

/** What is read before the checks run (they may write files): the tree, its head, the checks base and the stamp. */
/**
 * The paths the branch changed since `checksBase` when every one of them is documentation (docs-paths.js), else null: a deleted or
 * renamed file counts under its old and its new path, so removing code is never "only documentation"; an empty diff, a job that fixes
 * the base, a repository with no way to run tests and a diff git cannot read all run the checks as always.
 */
function docsOnlyChange(job, t, checksBase) {
  if (t.kind === 'none' || (job.base_fix && t.main) || !checksBase || !docsGlobs(t.docsConfig).length) return null;
  const entries = diffEntries(t.worktree, checksBase, 'HEAD');
  if (!entries) return null;
  // A symlink or a submodule named like a doc is not one: a link can point at code.
  if (entries.some((e) => [e.oldMode, e.newMode].some((m) => m === '120000' || m === '160000'))) return null;
  const paths = entries.map((e) => e.path);
  return docsOnly(paths, t.docsConfig) ? paths : null;
}

function prepareTarget(root, job, t) {
  const dirty = uncommitted(t.worktree);
  const head = headSha(t.worktree);
  const inputs = t.generated ? checksInputs(root, { extra: [['generated/checks.sh', t.generated.script]] }) : checksInputs(t.checksRoot);
  // A job that fixes the base is judged on everything: its goal is the whole base.
  const checksBase = job.base_fix && t.main ? null : mergeBase(t.worktree, t.base);
  return { dirty, head, inputs, checksBase, docs: docsOnlyChange(job, t, checksBase) };
}

/** One line: engine-written values can hold a newline (a path, a git or config error), and a continuation line must never sit unprefixed in the head of a report. */
const oneLine = (v) => String(v).replace(/\s+/g, ' ').trim();

const MAX_LISTED = 20;
const filesWord = (n) => `${n} file${n === 1 ? '' : 's'}`;
/** The `Checks skipped:` line of a documentation-only repository. */
const skipLine = (paths) => `Checks skipped: only documentation changed (${filesWord(paths.length)})`;
const skipList = (paths) => [...paths.slice(0, MAX_LISTED).map((x) => `- ${x}`), ...(paths.length > MAX_LISTED ? [`- ... and ${paths.length - MAX_LISTED} more`] : [])];

/** The protected-test rule for one repository: `{error, paths}`. A related repository without a factory of its own has none. */
function guardOf(t) {
  if (t.configError) return { error: t.configError, paths: [] };
  return t.kind === 'factory' ? protectedChanges(t.worktree, t.base, t.protectedTests) : { error: null, paths: [] };
}

/**
 * Runs the checks of one repository. The caller holds the checks slot.
 * A first failure that could be intermittent (not a failed start, not a protected-test change, not uncommitted work) is run once more
 * while the slot is still held, like the base check does: the second run decides, and `confirm` keeps both. Costs one more run only on a failure.
 */
function executeTarget(root, config, job, t, p, load = loadPerCore()) {
  if (p.docs) return { checks: { code: 0, output: `${[skipLine(p.docs), ...skipList(p.docs)].join('\n')}\n` }, spanMs: 0, skipped: true };
  const scope = job.base_fix && t.main ? undefined : { base: p.checksBase ?? undefined, head: p.head ?? undefined };
  const limit = gateTimeoutMinutes(config);
  const timeoutMs = limit ? Math.round(limit * 60000) : undefined;
  const once = () => {
    const started = Date.now(); // the wait for the slot is not part of the run
    let checks;
    if (t.main) checks = runChecks(root, t.worktree, { scope, timeoutMs });
    else if (t.generated) {
      // Another repository's code: no secrets of this machine and no factory environment in it (not even FACTORY_ROOT: it has no factory).
      const script = writeRepoChecks(jobDir(root, job.id), t.worktree, t.name).path;
      checks = runChecks(root, t.worktree, { script, scope, dropEnv: [...SECRET_ENV, 'FACTORY_ROOT'], dropFactoryEnv: true, timeoutMs });
    } else checks = runChecks(t.checksRoot, t.worktree, { root: t.checksRoot, scope, dropEnv: SECRET_ENV, dropFactoryEnv: true, timeoutMs });
    return { checks, spanMs: Date.now() - started };
  };
  const guard = guardOf(t);
  const first = once(); // `load` was read when the gate started: it says how busy the machine was as the checks began
  const again = confirmFailures(config) && first.checks.code !== 0 && !first.checks.failedToStart && !first.checks.timedOut && !p.dirty.length && !guard.error && !guard.paths.length;
  if (!again) return { ...first, guard, limit, load };
  const second = once();
  return { ...second, guard, limit, load, confirm: { first: first.checks, firstSpanMs: first.spanMs } };
}

/** Writes the report (and the log next to it) of one repository and returns whether it passed. */
function reportTarget(root, config, job, t, p, r, outFile) {
  const { checks, spanMs, skipped = false, confirm = null, limit = null, load = null } = r;
  const busy = busySentence(load);
  const timedOutMinutes = checks.timedOut ? limit : null;
  const firstExit = timedOutMinutes && confirm ? confirm.first.code : null; // a real failure, then a hang on the second run
  const { dirty, head, inputs, checksBase } = p;
  const guard = r.guard ?? guardOf(t);
  const flakyExit = confirm && checks.code === 0 ? confirm.first.code : null; // passed only on the second run
  const confirmed = Boolean(confirm) && checks.code !== 0 && !checks.timedOut; // a second run that hung confirms nothing
  const visual = t.main && checks.code === 0 ? runVisualCheck(root, config, job, outFile) : null;
  const visualSkippedForChecks = t.main && checks.code !== 0 && config.visual && withImplied(job.intake?.surfaces).includes('ui');
  const unverified = t.kind === 'none';
  const pass = checks.code === 0 && !guard.error && guard.paths.length === 0 && dirty.length === 0 && visual?.status !== 'FAIL';
  const log = tail(checks.output, LOG_LINES);
  const longest = Math.max(0, ...(log.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const violations = guard.error ? [guard.error] : guard.paths;
  const logFile = outFile.replace(/\.md$/, '') + '.log';
  writeAtomic(logFile, capLog(checks.output)); // stays in the job folder: see capLog
  const firstLog = logFile.replace(/\.log$/, '.first-run.log'); // the failed first run is evidence, never overwritten by the final log
  if (confirm) writeAtomic(firstLog, capLog(confirm.first.output));
  else rmSync(firstLog, { force: true }); // a stale one from an earlier attempt
  const visualCell = visual ? (visual.status === 'ERROR' ? 'ERROR (not blocking)' : visual.status) : null;
  writeAtomic(outFile, [
    `GATE: ${pass ? 'PASS' : 'FAIL'}`,
    ...engineLines(engineVersion()),
    '',
    ...(t.name ? [`Repository: ${t.name} (${t.slug}) · Checks: ${t.kind}`, ''] : []),
    skipped && pass ? `The checks were skipped: only documentation changed${head ? `, on commit ${head.slice(0, 7)}` : ''}.` : summarySentence({ pass, spanMs, head, code: checks.code, violations: violations.length, dirty: dirty.length, visualFailed: visual?.status === 'FAIL', flakyExit, confirmed, timedOutMinutes, firstExit }),
    ...(busy ? ['', busy] : []),
    '',
    // `Checks exit code: 0` stays on a skip: red-base.js reads it to tell "the checks failed" from "something else failed", and a skipped
    // gate that fails on an uncommitted file must not be held on a red base it did not cause.
    `Checks exit code: ${checks.code}`,
    ...(load !== null ? [loadLine(load)] : []),
    ...(skipped ? [] : [durationLine(spanMs), ...(confirm ? [firstDurationLine(confirm.firstSpanMs)] : [])]),
    ...(timedOutMinutes ? [timedOutLine(timedOutMinutes)] : []),
    ...(firstExit !== null ? [firstRunLine(firstExit)] : []),
    ...(flakyExit !== null ? [flakyLine(flakyExit)] : []),
    ...(confirmed ? [`Failure confirmed: the second run failed too (first run exit ${confirm.first.code}, second run exit ${checks.code})`] : []),
    ...(skipped ? [skipLine(p.docs), ...skipList(p.docs)] : []),
    `Tested head: ${head ?? 'unknown'}`,
    `Checks base: ${checksBase ?? 'none'}`,
    `Checks inputs: ${inputs}`,
    ...(unverified ? ['Verification: none (no automatic verification: the files of this repository show no way to run its tests, so the gate checked nothing; the reviewers and the pull request say so)'] : []),
    `Protected test violations: ${violations.length ? '' : 'none'}`,
    ...violations.map((v) => `- ${oneLine(v)}`),
    `Uncommitted changes: ${dirty.length ? 'commit them; the gate tests only committed work' : 'none'}`,
    ...dirty.slice(0, 20).map((v) => `- ${oneLine(v)}`),
    ...(visual ? visualLines(visual) : visualSkippedForChecks ? ['Visual check: not run (checks failed)'] : []),
    ...(t.main ? projectMapLines(projectMapStatus(t.worktree, t.base)).map(oneLine) : []),
    '',
    '## Steps',
    '',
    ...table(['Step', 'Result'], [
      skipped ? ['Checks', `skipped: only documentation changed (${filesWord(p.docs.length)})`] : ['Checks (full mode)', `exit ${checks.code} in ${formatSpan(spanMs)}${confirm ? ` (second run; the first exited ${confirm.first.code} in ${formatSpan(confirm.firstSpanMs)}, log: ${basename(firstLog)})` : ''}${unverified ? ' (no automatic verification)' : ''}`],
      ['Protected tests', violations.length ? `${violations.length} problem${violations.length === 1 ? '' : 's'}` : 'none changed'],
      ['Working tree', dirty.length ? 'uncommitted changes' : 'clean'],
      ...(visualCell ? [['Visual check', visualCell]] : []),
    ]),
    ...(visual?.status === 'FAIL' ? ['', '## Visual findings', '', ...tail(visual.text, 80).split('\n')] : []),
    '',
    `## Log (last ${LOG_LINES} lines)`,
    '',
    `Full log: \`${basename(logFile)}\`${confirm ? `; the first run's log: \`${basename(firstLog)}\`` : ''}`,
    '',
    fence,
    log,
    fence,
    '',
  ].join('\n'));
  return { pass, flakyExit, timedOutMinutes, firstExit, busy };
}

/**
 * Runs the gate for a job and writes the report. The full checks run holding the machine-wide checks slot (checks-lock.js).
 * `options.slot` says the caller already holds it (and releases it). `options.notes`, an array, receives the sentences a person
 * should read next to the verdict (a pass that needed a second run, a timeout, a busy machine); the CLI prints them on stderr.
 * `options.load` replaces the machine's load per core (tests).
 *
 * A job with several repositories (`isMultiRepo`) checks each one that is not merged (and, with `options.only`, is named there), in plan
 * order, taking the slot once for all of them. Every repository runs even after a failure, so one round reports every failure. Each
 * writes `<outFile minus .md>-<name>.md` and `.log`; `outFile` is the aggregate and passes only when every repository passed.
 * @returns {boolean} true on PASS
 * @throws {ChecksBusy} when the slot stayed busy past the wait: nothing ran and nothing was written
 */
export function gate(root, job, outFile, options = {}) {
  const config = loadConfig(root);
  const multi = isMultiRepo(job);
  const only = Array.isArray(options.only) ? options.only : null;
  const list = multi ? jobRepos(job).filter((r) => !r.merged && (!only || only.includes(r.name))) : [{ main: true }];
  const targets = list.map((entry) => targetOf(root, config, job, entry));
  const prepared = targets.map((t) => prepareTarget(root, job, t));
  const runAll = () => targets.map((t, i) => executeTarget(root, config, job, t, prepared[i], 'load' in options ? options.load : loadPerCore()));
  // The slot protects a heavy run: a pass in which every repository is documentation only has nothing to protect.
  const results = options.slot || prepared.every((p) => p.docs) ? runAll() : withChecksSlot(slotOptions({ root, config, job: job.id, kind: 'gate' }), runAll);
  if (!multi) {
    const { pass, flakyExit, timedOutMinutes, busy } = reportTarget(root, config, job, targets[0], prepared[0], results[0], outFile);
    if (flakyExit !== null) options.notes?.push(`GATE: PASS only on a second run (the first run failed with exit ${flakyExit}); a person merges this job`);
    if (timedOutMinutes) options.notes?.push(timeoutNote(timedOutMinutes));
    if (busy) options.notes?.push(busy);
    writeRoundContext(root, config, job, outFile, measureOf(root, config, job, results));
    return pass;
  }
  const rows = targets.map((t, i) => {
    const file = reportFile(outFile, t.name);
    return { t, ...reportTarget(root, config, job, t, prepared[i], results[i], file), file, head: prepared[i].head, skipped: Boolean(prepared[i].docs) };
  });
  const pass = rows.every((r) => r.pass);
  for (const r of rows) if (r.busy) options.notes?.push(`${r.t.name}: ${r.busy}`);
  for (const r of rows) if (r.timedOutMinutes) options.notes?.push(`${r.t.name}: ${timeoutNote(r.timedOutMinutes)}`);
  for (const r of rows) if (r.flakyExit !== null) options.notes?.push(`${r.t.name}: GATE: PASS only on a second run (the first run failed with exit ${r.flakyExit}); a person merges this job`);
  writeAtomic(outFile, aggregateReport(rows, pass));
  writeRoundContext(root, config, job, outFile, measureOf(root, config, job, results));
  return pass;
}

/** What the gate says on its output when the checks hit the limit: the job goes to a person. */
const timeoutNote = (minutes) => `GATE: FAIL, the checks did not finish in ${minutesWord(minutes)} and were stopped; do not send the job to the builder: it needs a person`;

const KIND_WORD = { factory: 'its factory', generated: 'generated', none: 'none' };

/** The aggregate report of a multi-repository gate: the verdict on the first line (gateOf reads it), a count, and a row per repository. */
export function aggregateReport(rows, pass) {
  const failed = rows.filter((r) => !r.pass).map((r) => r.t.name);
  const count = `${rows.length} repositor${rows.length === 1 ? 'y' : 'ies'}: ${rows.length - failed.length} passed${failed.length ? `, ${failed.length} failed (${failed.join(', ')})` : ''}.`;
  const unverified = rows.filter((r) => r.t.kind === 'none').map((r) => r.t.name);
  const flaky = rows.filter((r) => r.flakyExit !== null);
  const timedOut = rows.filter((r) => r.timedOutMinutes);
  return [
    `GATE: ${pass ? 'PASS' : 'FAIL'}`,
    ...engineLines(engineVersion()),
    '',
    count,
    ...(timedOut.length ? ['', `The checks of ${timedOut.map((r) => r.t.name).join(', ')} did not finish in ${minutesWord(timedOut[0].timedOutMinutes)} and were stopped; a person looks at it, it does not go back to the builder.`, '', timedOutLine(timedOut[0].timedOutMinutes), ...(timedOut.find((r) => r.firstExit != null) ? [firstRunLine(timedOut.find((r) => r.firstExit != null).firstExit), `(the first run of ${timedOut.find((r) => r.firstExit != null).t.name} had failed for real before its second run hung.)`] : [])] : []),
    ...(flaky.length ? ['', `The checks of ${flaky.map((r) => r.t.name).join(', ')} passed only on a second run, so a person merges this job.`, '', flakyLine(flaky[0].flakyExit)] : []),
    '',
    ...table(['Repository', 'Checks', 'Result', 'Tested head', 'Report'], rows.map((r) => [r.t.name, r.t.main ? 'factory' : KIND_WORD[r.t.kind], r.pass ? (r.skipped ? 'pass (checks skipped: only documentation changed)' : 'pass') : 'fail', r.head ?? 'unknown', basename(r.file)])),
    ...(unverified.length ? ['', `Verification: none (${unverified.join(', ')})`] : []),
    '',
  ].join('\n');
}

/** What a person should know about a gate that passed only on a second run; [] for any other report. */
export function gateWarnings(reportText) {
  const { flakyExit } = gateExtras(reportText);
  return flakyExit === null ? [] : [`the gate passed only on a second run (the first run failed with exit ${flakyExit}): a flaky test or a loaded machine; the factory will not merge this job, a person does`];
}

/**
 * selfcheck's warnings for the job's current head, computed read-only (never fails the gate), plus the gate's own: a pass that needed a
 * second run. `report` is the checks.md read for the latter, the round's by default.
 */
export function processWarnings(root, config, job, report = join(jobDir(root, job.id), `round-${job.round}`, 'checks.md')) {
  let found = [];
  try {
    found = selfcheckFindings(root, job, config).warnings;
  } catch (err) {
    process.stderr.write(`gate: process warnings not computed: ${err.message}\n`);
  }
  return [...found, ...gateWarnings(readText(report))];
}

/** Jobs of this repository whose gate the median of the context block covers. */
const MEDIAN_JOBS = 20;

/** What the `## Tests and gate` block of context.md says (see round-context.js): the job's tests (stored in job.json), this gate's duration and load, the median of the last jobs'. Null when it cannot be read. */
function measureOf(root, config, job, results) {
  try {
    const spans = results.filter((r) => !r.skipped).map((r) => r.spanMs);
    const loads = results.map((r) => r.load).filter((l) => l !== null && l !== undefined);
    return {
      tests: job.tests ?? null, // computed once per round by `job to gate`: no git here
      spanMs: spans.length ? spans.reduce((a, b) => a + b, 0) : null,
      load: loads.length ? Math.max(...loads) : null,
      history: medianGateSpan(recentLocalJobs(root, MEDIAN_JOBS + 1), { exclude: job.id }),
    };
  } catch (err) {
    process.stderr.write(`gate: tests and gate block not measured: ${err.message}\n`);
    return null;
  }
}

/** round-N/context.md for the reviewers (see round-context.js). Informational: it never fails the gate. */
function writeRoundContext(root, config, job, outFile, measure = null) {
  try {
    writeAtomic(join(dirname(outFile), 'context.md'), roundContext(root, config, job, processWarnings(root, config, job, outFile), measure));
  } catch (err) {
    process.stderr.write(`gate: context.md not written: ${err.message}\n`);
  }
}

function main(args) {
  const [id, ...rest] = args;
  let out = null;
  if (rest.length === 2 && rest[0] === '--out') out = resolve(rest[1]);
  else if (rest.length) throw new Usage('gate <job-id> [--out <file>]');
  if (!id) throw new Usage('gate <job-id> [--out <file>]');
  const root = factoryRoot();
  const dir = jobDir(root, id);
  const text = readText(join(dir, 'job.json'));
  if (text === null) throw new Error(`no job ${id}`);
  const job = JSON.parse(text);
  if (!out) {
    if (!(job.round >= 1)) throw new Usage(`${id} has no build round yet`);
    out = join(dir, `round-${job.round}`, 'checks.md');
  }
  let pass;
  const notes = [];
  try {
    pass = gate(root, job, out, { notes });
  } catch (err) {
    if (!(err instanceof ChecksBusy)) throw err;
    process.stdout.write(`${id} GATE: WAITING for the checks slot held by ${holderSentence(err.holder)}; the job stays at gate, try again on the next pass\n`);
    return EXIT_WAITING;
  }
  process.stdout.write(`${id} GATE: ${pass ? 'PASS' : 'FAIL'}\n`);
  for (const note of notes) process.stderr.write(`${id} ${note}\n`); // stdout keeps its one-line contract
  return pass ? 0 : 1;
}

if (isMain(import.meta.url)) runCli(main);
