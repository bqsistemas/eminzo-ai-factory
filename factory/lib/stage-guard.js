// factory/bin/stage-guard: the job worker's one PreToolUse hook (matcher Edit|Write|MultiEdit|NotebookEdit|Bash).
// Tool availability is not authorization: the worker has every tool in every stage, so this hook reads the REAL stage from
// job.json (the job folder comes from the agent's transcript, like ensure-output) and applies that stage's policy:
//   intake, spec  the edit family may write only the stage's output file in the job folder of the main checkout; Bash is read-only
//   build         the builder's guards: protect-tests for the edit family, guard-tests for Bash
//   any other     the worker is idle: no writes, Bash read-only
//   no job context, or a job.json that cannot be read: FAIL CLOSED for the edit family and for any Bash that is not read-only
// The engine checks every stage output when it closes the stage (`job <id> check`), hooks or not.
// The old hooks keep working on their own for the reviewers and the classic agents.
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';


import { decide as guardTests } from './guard-tests.js';
import { agentTranscript, folders } from './job-context.js';
import { decide as protectTests, realResolve, repoOf } from './protect-tests.js';
import { isolationPolicy } from './isolation.js';
import { planOf, probe, sandboxTool, shellQuote, wrapCommand } from './sandbox.js';
import { nameSlug } from './repos.js';
import { verdictFor as readOnly } from './read-only-bash.js';
import { isWorkerStage, stageContract } from './stage-contracts.js';
import { engineDir, factoryRoot, installedEngine, isMain, loadConfig, readText } from './util.js';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const tag = (text) => `stage-guard: ${text}`;
const realOr = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };

/**
 * The main checkout the hook works for: the project dir Claude Code names (`CLAUDE_PROJECT_DIR`, as protect-tests reads it) when it
 * is an existing absolute folder of a repository, else factoryRoot(). The hook's own cwd can be a worktree of a related repository.
 */
function mainCheckout(env) {
  const dir = env?.CLAUDE_PROJECT_DIR;
  if (typeof dir === 'string' && isAbsolute(dir) && existsSync(dir) && statSync(dir).isDirectory()) {
    const repo = repoOf(dir);
    if (repo && !repo.error && repo.main) return repo.main;
  }
  return factoryRoot();
}

/** The job of a hook call: `{ root, jobRel, stage }`, or `{ why }` when it cannot be told (never throws). */
function jobOf(input, env) {
  const transcript = agentTranscript(input);
  if (!transcript) return { why: 'no job context: the hook input has no agent transcript' };
  let root;
  try {
    root = mainCheckout(env);
  } catch {
    return { why: 'no job context: the main checkout is unknown' };
  }
  const jobRel = folders(transcript, root).job;
  if (!jobRel) return { why: 'no job context: the agent transcript names no job folder' };
  let job;
  try {
    job = JSON.parse(readText(join(root, jobRel, 'job.json')) ?? 'null');
  } catch {
    return { why: `${jobRel}/job.json is not valid JSON` };
  }
  if (typeof job?.stage !== 'string' || !job.stage) return { why: `${jobRel}/job.json is missing or has no stage` };
  return { root, jobRel, stage: job.stage, job };
}

/** `{ allow }` when `target` is the stage's output file of the job folder (a plain path, no symlink), else `{ deny }`. */
function ownOutput({ root, jobRel, stage }, target, cwd) {
  const { output } = stageContract(stage);
  const denied = (why) => ({ deny: tag(`the ${stage} stage may write only factory/jobs/${jobRel.split('/').pop()}/${output} in the main checkout (${why})`) });
  if (typeof target !== 'string' || !target) return denied('no file path');
  if (target.split(/[\\/]/).includes('..')) return denied('a path with .. is refused');
  // A relative path means what the tool means: relative to the session's cwd, never silently to the main checkout.
  if (!isAbsolute(target) && !(typeof cwd === 'string' && isAbsolute(cwd) && existsSync(cwd) && statSync(cwd).isDirectory())) return denied('a relative path needs the session cwd, which the hook did not get');
  const path = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
  const realRoot = realOr(root);
  const expected = [join(root, jobRel, output), join(realRoot, jobRel, output)];
  if (!expected.includes(path)) return denied(`${target} is another file`);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return denied('the output is a symlink');
    if (stat.nlink > 1) return denied('the output has another hard link');
  } catch { /* not written yet: fine */ }
  if (realOr(join(root, jobRel)) !== join(realRoot, jobRel)) return denied('the job folder is a symlink');
  return { allow: true };
}

// --- build isolation --------------------------------------------------------------------------------------------------
// protect-tests keeps the builder out of protected tests and the main checkout, but it allows a write into ANOTHER job's
// worktree or outside any repository. The worker adds its own rule: at build it writes only in this job's authorized places.

const inside = (path, dir) => { const rel = relative(dir, path); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); };

/** This job's authorized places at build: its worktree, the worktrees of the related repositories it may change, and its build.md and plan.md. */
function places({ root, jobRel, job }) {
  const id = jobRel.split('/').pop();
  const main = realOr(root);
  const dirs = [join(main, '.worktrees', id)];
  const byName = new Map();
  const repos = Array.isArray(job.repos) ? job.repos.filter((r) => r && typeof r.name === 'string') : [];
  const primary = repos.find((r) => r.main);
  if (primary) byName.set(primary.name.toLowerCase(), dirs[0]);
  for (const r of repos) {
    if (!r.main && !r.merged) {
      const dir = join(main, '.worktrees', 'repos', nameSlug(r.name), id);
      dirs.push(dir);
      byName.set(r.name.toLowerCase(), dir);
    }
  }
  return { main, dirs: dirs.map(realOr), byName: new Map([...byName].map(([k, d]) => [k, realOr(d)])), files: ['build.md', 'plan.md'].map((f) => join(main, jobRel, f)) };
}

const isAuthorized = (path, p) => p.dirs.some((d) => inside(path, d)) || p.files.includes(path);
const validCwd = (cwd) => typeof cwd === 'string' && isAbsolute(cwd) && existsSync(cwd) && statSync(cwd).isDirectory();

function buildEdit(ctx, input, env) {
  const verdict = protectTests(input, env);
  if (verdict.deny) return verdict;
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  const denied = (why) => ({ deny: tag(`the build stage writes only in this job's worktree and its own build.md and plan.md (${why})`) });
  if (typeof target !== 'string' || !target) return denied('no file path');
  if (!isAbsolute(target) && !validCwd(input.cwd)) return denied('a relative path needs the session cwd, which the hook did not get');
  const real = realResolve(isAbsolute(target) ? '/' : input.cwd, target);
  const p = places(ctx);
  if (p.dirs.some((d) => inside(real, join(d, '.git')))) return denied(`${target} is git metadata of a worktree`);
  return isAuthorized(real, p) ? verdict : denied(`${target} is outside them`);
}

// The engine commands that need what the sandbox takes away (git metadata, job.json) and so run outside it: `publish` (commit, push
// and the draft PR) and `building` (the board). Only this exact spelling, for THIS job, with no shell syntax: a message is one
// single-quoted word (nothing is expanded inside single quotes). The spelling is only recognized: the hook runs the main
// checkout's own engine, never a copy in the worktree the worker could have changed.
const JOB_ID = '\\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*';
const ENGINE_CALL = new RegExp(`^(?:"\\$CLAUDE_PROJECT_DIR"/factory/bin/job|factory/bin/job|eminzo job) (${JOB_ID}) (publish(?: '[^'\\n\\r]*')?|building [A-Za-z0-9][A-Za-z0-9-]*)$`);

/**
 * `{ command }` (rewritten to run the engine itself, never a copy in a worktree) when `command` is such a call for `id`; `{ deny }`
 * when no engine can be pinned (the installed one, EMINZO_ENGINE, else the main checkout's own factory/lib/job.js); else null.
 */
function engineCall(command, id, root) {
  const m = ENGINE_CALL.exec(command.trim());
  if (!m || m[1] !== id) return null;
  const installed = installedEngine();
  const entry = join(engineDir(root), 'lib/job.js');
  if (!existsSync(entry)) return { deny: tag('the engine to run `job <id> publish` cannot be resolved (no installed engine and no factory/lib/job.js in the main checkout); nothing was run') };
  const env = `FACTORY_ROOT=${shellQuote(root)}${installed ? ` EMINZO_ENGINE=${shellQuote(installed)}` : ''}`;
  return { command: `${env} ${shellQuote(process.execPath)} ${shellQuote(entry)} ${m[1]} ${m[2]}` };
}

/**
 * The directory a build command runs in, or `{ deny }`. The worker is a background subagent whose shell starts in the MAIN checkout,
 * so the harness chooses the directory: a session cwd already inside an authorized worktree is kept; a cwd in the main checkout
 * (outside every job worktree) becomes the job's worktree: the only one, or for a multi-repo job the repository the engine was told
 * is active (`job <id> building <name>`, job.building). Anything else (a bad cwd, another job's worktree, a folder outside the
 * checkout, no or an unknown active repository, a worktree that is not there) is denied: nothing falls back to the main checkout.
 */
function executionDir(ctx, p, input) {
  const denied = (why) => ({ deny: tag(`the build stage's shell works only in this job's worktree (${why})`) });
  if (!validCwd(input.cwd)) return denied('the hook did not get the session cwd');
  const cwd = realResolve('/', input.cwd);
  if (p.dirs.some((d) => inside(cwd, d))) return { cwd, redirected: false };
  if (!inside(cwd, p.main)) return denied(`the shell starts in ${input.cwd}, which is not in it`);
  const worktrees = join(p.main, '.worktrees');
  if (cwd === worktrees) return denied(`the shell starts in ${input.cwd}, the worktrees folder itself, which is not a worktree`);
  if (inside(cwd, worktrees)) return denied(`the shell starts in ${input.cwd}, another job's worktree or a folder of worktrees, which is not this job's`);
  let dir = p.dirs[0];
  const named = ctx.job.building?.repo;
  let active = typeof named === 'string' ? p.byName.get(named.toLowerCase()) : undefined;
  // A stale `building` naming a repository that has since merged is deterministic when exactly one live repository remains.
  const merged = typeof named === 'string' && (ctx.job.repos ?? []).some((r) => r?.merged && String(r.name).toLowerCase() === named.toLowerCase());
  if (!active && merged && p.dirs.length === 1) active = p.dirs[0];
  // A named active repository must resolve (a foreign one is refused); with several live repositories one must be named.
  if ((named !== undefined && !active) || (p.dirs.length > 1 && !active)) {
    return denied(`the job has no valid active repository; run \`job ${ctx.jobRel.split('/').pop()} building <name>\` first`);
  }
  if (active) dir = active;
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return denied(`its worktree ${dir} does not exist`);
  return { cwd: dir, redirected: true };
}

/**
 * Bash at build: the harness picks the execution directory (executionDir), the builder's own guard (no full suite) sees that
 * directory, and then the command is rewritten to run there inside the OS sandbox of the job's isolation policy (isolation.js,
 * sandbox.js). If the sandbox is missing or the probe shows it does not work, there is no build shell. There is no way to turn it off.
 */
function buildBash(ctx, input, opts = {}) {
  const p = places(ctx);
  const command = input.tool_input?.command;
  const id = ctx.jobRel.split('/').pop();
  // The engine calls do not depend on the cwd (the hook runs the engine itself, pinned to the main checkout): a multi-repo worker
  // can name its active repository before it has one.
  const engine = typeof command === 'string' ? engineCall(command, id, p.main) : null;
  if (engine) return engine.deny ? engine : { allow: true, updatedInput: { ...input.tool_input, command: engine.command } };
  const where = executionDir(ctx, p, input);
  if (where.deny) return where;
  const { cwd } = where;
  const suite = guardTests({ ...input, cwd });
  if (suite.deny) return suite;
  if (typeof command !== 'string') return suite;
  const platform = opts.platform ?? process.platform;
  const tool = opts.tool ?? sandboxTool(platform);
  const plan = planOf(isolationPolicy({ root: ctx.root, config: loadConfigSafe(ctx.root) }, { ...ctx.job, id }, { home: opts.home }), p.main, platform);
  const checked = opts.probe === false ? { ok: true } : probe(plan, cwd, tool);
  if (!checked.ok) return { deny: tag(`the build shell must run in an OS sandbox and cannot (${checked.reason}); nothing was run`) };
  const wrapped = wrapCommand(command, plan, cwd, tool);
  if (wrapped.deny) return { deny: tag(`the build shell must run in an OS sandbox and cannot (${wrapped.deny}); nothing was run`) };
  // bwrap starts in `cwd` itself (--chdir); sandbox-exec keeps the caller's directory, so a redirect is a subshell `cd` outside it
  // (the path is single-quoted; the worker's command stays the byte-for-byte argument of `bash -c`).
  const run = where.redirected && tool.kind === 'sandbox-exec' ? `(cd ${shellQuote(cwd)} && ${wrapped.command})` : wrapped.command;
  return { allow: true, updatedInput: { ...input.tool_input, command: run } };
}

/** The factory config of the checkout, or {} when it cannot be read: then no cache is authorized (never more permissive). */
function loadConfigSafe(root) {
  try { return loadConfig(root); } catch { return {}; }
}

/**
 * The verdict for one PreToolUse call: `{ deny: reason }` or `{ allow: true, note? }`. Never throws.
 * `env` is passed to protect-tests (CLAUDE_PROJECT_DIR).
 */
export function decide(input, env = process.env, opts = {}) {
  try {
    const tool = input?.tool_name;
    const edit = EDIT_TOOLS.has(tool);
    if (!edit && tool !== 'Bash') return { allow: true };
    const command = input?.tool_input?.command;
    const readOnlyVerdict = (why) => {
      const v = typeof command === 'string' ? readOnly(command) : { deny: 'the hook got no command to check' };
      return v.deny ? { deny: `${v.deny} (${tag(why)})` } : v;
    };
    const ctx = jobOf(input, env);
    if (!ctx.stage) return edit ? { deny: tag(`${ctx.why}; writes are refused when the stage cannot be identified`) } : readOnlyVerdict(ctx.why);
    const { stage } = ctx;
    if (stage === 'build') return edit ? buildEdit(ctx, input, env) : buildBash(ctx, input, opts);
    if (!isWorkerStage(stage)) {
      if (edit) return { deny: tag(`the job is at ${stage} and the worker is idle: it writes nothing`) };
      return readOnlyVerdict(`the job is at ${stage} and the worker is idle`);
    }
    if (!edit) return readOnlyVerdict(`the ${stage} stage only reads the code`);
    // An output file is never a notebook: NotebookEdit has nothing to do in these stages.
    if (tool === 'NotebookEdit') return { deny: tag(`the ${stage} stage writes ${stageContract(stage).output} with Write, never a notebook`) };
    return ownOutput(ctx, input.tool_input?.file_path, input.cwd);
  } catch (err) {
    return { deny: tag(`could not decide (${err.message}); refused`) };
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    process.stderr.write(`${tag('refused: the hook input is not JSON')}\n`);
    return 2;
  }
  const verdict = decide(input);
  if (verdict.deny) {
    process.stderr.write(`${verdict.deny}\n`);
    return 2;
  }
  if (verdict.note) process.stderr.write(`${tag(`not enforced: ${verdict.note}`)}\n`);
  // updatedInput replaces the whole tool input. No permissionDecision: the user's own permission rules still apply to the new call.
  if (verdict.updatedInput) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: verdict.updatedInput } }));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
