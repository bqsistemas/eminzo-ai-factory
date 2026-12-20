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
import { isAbsolute, join, resolve } from 'node:path';

import { decide as guardTests } from './guard-tests.js';
import { agentTranscript, folders } from './job-context.js';
import { decide as protectTests, repoOf } from './protect-tests.js';
import { verdictFor as readOnly } from './read-only-bash.js';
import { isWorkerStage, stageContract } from './stage-contracts.js';
import { factoryRoot, isMain, readText } from './util.js';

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
  return { root, jobRel, stage: job.stage };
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

/**
 * The verdict for one PreToolUse call: `{ deny: reason }` or `{ allow: true, note? }`. Never throws.
 * `env` is passed to protect-tests (CLAUDE_PROJECT_DIR).
 */
export function decide(input, env = process.env) {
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
    if (stage === 'build') return edit ? protectTests(input, env) : guardTests(input);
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
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
