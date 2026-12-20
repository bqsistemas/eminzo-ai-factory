// factory/bin/ensure-output <file> <first-line-regex>: the output contract check.
// Exits 2 with a clear message on stderr when the file is missing or its first line
// does not match, so a Stop hook keeps the agent working until its deliverable exists.
//
// <file> may hold {job} and {round}. They resolve to the job and round folders named in
// the agent's first prompt ("Job folder: ...", "Round folder: ..."), read from the hook
// input (agent_transcript_path), so one hook line works for every job. Relative paths
// resolve against the main checkout; the prompt now names them as absolute paths of the main
// checkout, accepted only when they are exactly <main checkout>/factory/jobs/<id>[/round-N]
// (any other absolute path is ignored and never read). The file is always looked up in that
// folder of the main checkout: a copy in the job's worktree or in round-N/ does not count.
// With no job context the check is skipped: this is not a factory run. Folder values that are
// not plain factory/jobs/<id>[/round-N] paths are ignored (fail open, with a note). The check blocks an agent at most MAX_BLOCKS times
// (counted per agent transcript, reset by a pass), so a retry that another Stop hook already
// consumed still cannot finish without its file, and nothing can loop forever.
// Not verified: whether this Stop hook runs when an agent ends with SubagentHandback. This suite cannot
// prove it, so the orchestrator's own `head -1` check of the file (the SKILLs) is the authority.
// Existing hook patterns are accepted verbatim, but only these fixed contracts are executable.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

import { startsWithClarify } from './clarify.js';
import { parseIntake } from './intake.js';
import { WORKER_STAGES, jobStageOf, workerStageOf } from './job-stage.js';
import { specCriteriaRefusal } from './selfcheck.js';
import { Usage, factoryRoot, firstLine, isMain, readText, runCli } from './util.js';

const USAGE = 'ensure-output <file> <first-line-regex>   ({job} and {round} in <file> resolve from the hook input)\n'
  + '       ensure-output --by-stage   (the job worker: the file and first line of the stage in job.json)';
// Blocks per agent transcript before the hook lets go.
const MAX_BLOCKS = 2;
const JOB_FOLDER = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)$/;
const ROUND_FOLDER = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)\/round-[1-9]\d*$/;

/**
 * A folder value of the prompt as the relative `factory/jobs/<id>[/round-N]` form: itself when it is
 * relative, or the tail of an absolute path that is exactly <main checkout>/<that tail>. Anything else is null.
 */
function relativeFolder(value) {
  if (!isAbsolute(value)) return value;
  const tail = /\/(factory\/jobs\/\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*(?:\/round-[1-9]\d*)?)$/.exec(value)?.[1];
  if (!tail) return null;
  try {
    return resolve(value) === resolve(factoryRoot(), tail) ? tail : null;
  } catch {
    return null;
  }
}
const PLACEHOLDER = /\{(job|round)\}/g;
// Keep the exact arguments used by installed hooks. Never compile a CLI-provided pattern:
// arbitrary regular expressions can cause catastrophic backtracking on an agent's output.
const CONTRACTS = new Map([
  ['^(ACCEPT|NEEDS-INFO|REJECT)( |$)', /^(ACCEPT|NEEDS-INFO|REJECT)( |$)/],
  // Intake may ask the person first (ADR 0001); the engine refuses a CLARIFY it does not allow.
  ['^(ACCEPT|NEEDS-INFO|REJECT|CLARIFY)( |$)', /^(ACCEPT|NEEDS-INFO|REJECT|CLARIFY)( |$)/],
  ['^# Spec: ', /^# Spec: /],
  ['^STATUS: (READY|BLOCKED)( |$)', /^STATUS: (READY|BLOCKED)( |$)/],
  ['^VERDICT: (PASS|CHANGES)( |$)', /^VERDICT: (PASS|CHANGES)( |$)/],
  ['^(APPROVE|ESCALATE)( |$)', /^(APPROVE|ESCALATE)( |$)/],
  // Direct callers also use word boundaries instead of the hooks' space-or-end suffix.
  ['^STATUS: (READY|BLOCKED)\\b', /^STATUS: (READY|BLOCKED)\b/],
  ['^VERDICT: (PASS|CHANGES)\\b', /^VERDICT: (PASS|CHANGES)\b/],
  ['^(APPROVE|ESCALATE)\\b', /^(APPROVE|ESCALATE)\b/],
]);

/**
 * What the engine would refuse in a worker stage's file beyond its first line, or null. It runs the engine's own checks, so the
 * hook never disagrees with the transition: intake.md goes through parseIntake (RISK, SURFACES, RESCOPED and the optional SIZE lines;
 * a CLARIFY is a question, not a decision, and has no header), spec.md must hold at least one readable acceptance criterion
 * (specCriteriaRefusal), and build.md has nothing beyond its first line (the engine reads only STATUS). What needs the job or its
 * config (the repositories intake names, the plan of a spec) is left to the transition.
 */
export function stageProblem(stage, text) {
  try {
    if (stage === 'intake' && !startsWithClarify(text)) parseIntake(text);
    if (stage === 'spec') return specCriteriaRefusal(text);
  } catch (err) {
    return err.message;
  }
  return null;
}

function counterPath(transcript) {
  try {
    const root = factoryRoot();
    const factoryDir = join(root, 'factory');
    const jobsDir = join(factoryDir, 'jobs');
    const stateDir = join(jobsDir, '.ensure-output');
    const safeDir = (dir) => {
      const stat = lstatSync(dir);
      return stat.isDirectory() && !stat.isSymbolicLink()
        && (typeof process.getuid !== 'function' || stat.uid === process.getuid())
        && (process.platform === 'win32' || (stat.mode & 0o022) === 0);
    };
    if (!safeDir(factoryDir)) throw new Error('factory directory is not private');
    mkdirSync(jobsDir, { recursive: true });
    if (!safeDir(jobsDir)) throw new Error('jobs directory is not private');
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(stateDir);
    if (!safeDir(stateDir) || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) {
      throw new Error('counter directory is not private');
    }
    return join(stateDir, `${createHash('sha256').update(transcript).digest('hex')}.count`);
  } catch (err) {
    // The orchestrator validates outputs too. Never write through an unsafe path or loop forever.
    process.stderr.write(`factory output contract: skipped unsafe counter state (${err.message}).\n`);
    return null;
  }
}

function hookInput() {
  if (process.stdin.isTTY) return null;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    return input && typeof input === 'object' ? input : null;
  } catch {
    return null;
  }
}

function promptText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((block) => (typeof block?.text === 'string' ? block.text : '')).join('\n');
}

/** Job and round folders from the first user prompt of a transcript. */
export function folders(transcriptPath) {
  const text = typeof transcriptPath === 'string' ? readText(transcriptPath) : null;
  if (!text) return {};
  for (const line of text.split('\n')) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.type !== 'user') continue;
    const prompt = promptText(entry.message?.content);
    const job = /^Job folder: (\S.*?)\/?\s*$/m.exec(prompt)?.[1];
    const round = /^Round folder: (\S.*?)\/?\s*$/m.exec(prompt)?.[1];
    const jobRel = job === undefined ? undefined : relativeFolder(job);
    const roundRel = round === undefined ? undefined : relativeFolder(round);
    const jobId = jobRel ? JOB_FOLDER.exec(jobRel)?.[1] : undefined;
    const roundId = roundRel ? ROUND_FOLDER.exec(roundRel)?.[1] : undefined;
    if ((job !== undefined && !jobId) || (round !== undefined && (!roundId || (jobId && roundId !== jobId)))) {
      process.stderr.write('factory output contract: ignored a job or round folder that is not a plain factory/jobs/<id>[/round-N] path.\n');
      return {};
    }
    return { job: jobRel, round: roundRel };
  }
  return {};
}

function main(args) {
  const byStage = args.length === 1 && args[0] === '--by-stage';
  if (!byStage && args.length !== 2) throw new Usage(USAGE);
  let [template, pattern] = args;
  let stage = null;

  const input = hookInput();
  // Only the agent's own transcript identifies its job; the main session's never does.
  const transcript = typeof input?.agent_transcript_path === 'string' ? input.agent_transcript_path : null;
  const counter = transcript ? counterPath(transcript) : null;
  if (transcript && !counter) return 0;
  const blocked = () => (counter ? Number(readText(counter)) || 0 : 0);
  // Without a transcript to count against, one block is the cap.
  if (input && !counter && input.stop_hook_active === true) return 0;
  if (counter && blocked() >= MAX_BLOCKS) {
    rmSync(counter, { force: true });
    return 0;
  }
  const fail = (message) => {
    if (counter) writeFileSync(counter, String(blocked() + 1));
    process.stderr.write(message);
    return 2;
  };
  if (byStage) {
    // The job worker does intake, spec and build in one session: the stage in job.json, read now, picks the contract.
    // Without a job or a worker stage (a stage the worker has no work in) this is not a worker run: skip, like no job context.
    if (!counter) return 0;
    const job = folders(transcript).job;
    stage = job ? workerStageOf(jobStageOf(job)) : null;
    if (!stage) return 0;
    ({ file: template, pattern } = WORKER_STAGES[stage]);
    template = `${job}/${template}`;
  }
  const regex = CONTRACTS.get(pattern);
  if (!regex) return fail(`factory output contract: unsupported first-line regex ${JSON.stringify(pattern)}.\n`);

  let path = template;
  if (PLACEHOLDER.test(template)) {
    PLACEHOLDER.lastIndex = 0;
    if (!counter) return 0; // not a hook run for an agent: nothing to resolve against
    const found = folders(transcript);
    const missing = [...template.matchAll(PLACEHOLDER)].some(([, key]) => !found[key]);
    if (missing) return 0;
    path = template.replace(PLACEHOLDER, (_, key) => found[key]);
  }
  if (!isAbsolute(path)) {
    let base;
    try {
      base = factoryRoot();
    } catch {
      base = process.cwd();
    }
    path = join(base, path);
  }

  const line = firstLine(path);
  if (line !== null && regex.test(line)) {
    // The job worker's stage file is also read the way the engine reads it, so a wrong layout is fixed in this session.
    const problem = stage ? stageProblem(stage, readText(path) ?? '') : null;
    if (problem) {
      return fail(`factory output contract: ${path} would be refused by the engine: ${problem}. `
        + 'Rewrite the file with the exact layout of your stage role, then check it again before you finish.\n');
    }
    if (counter) rmSync(counter, { force: true });
    return 0;
  }
  if (line === null) {
    return fail(`factory output contract: ${path} is missing. Write it with the Write tool, `
      + 'then run head -1 on it, before you finish.\n');
  }
  return fail(`factory output contract: the first line of ${path} is ${JSON.stringify(line)}; `
    + `it must match ${pattern}. Rewrite the file so its first line is the protocol token.\n`);
}

if (isMain(import.meta.url)) runCli(main);
