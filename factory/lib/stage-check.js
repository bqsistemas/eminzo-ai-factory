// The engine's close check of a worker stage (`job <id> check`): pure helpers, no git and no file reads, so they are testable
// on their own. The orchestrator of every runtime calls the check (Codex has no Stop hook), and hooks never replace it.
import { stageLogOf } from './index-db.js';
import { acceptsFirstLine, stageContract } from './stage-contracts.js';

// Same allowance `approve` gives decision.md: file clocks and the job's own clock are not the same clock.
export const SKEW_MS = 2000;

/** The time (ms) the job entered its current stage and round, from the last matching stage_log entry; null when unknown. */
export function enteredAt(job) {
  const log = stageLogOf(job).filter((e) => e?.stage === job.stage);
  const entry = [...log].reverse().find((e) => e.round == null || e.round === job.round) ?? log.at(-1);
  const at = Date.parse(entry?.at ?? '');
  return Number.isFinite(at) ? at : null;
}

/**
 * What is wrong with the output of `stage`: `line` is its first line (null when the file is missing), `mtimeMs` its
 * modification time, `entered` from enteredAt. Returns the list of problems, empty when the output is good.
 */
export function outputProblems(stage, { line, mtimeMs, entered }) {
  const { output, firstLine } = stageContract(stage);
  if (line === null) return [`${output} is missing`];
  const problems = [];
  if (!acceptsFirstLine(stage, line)) problems.push(`the first line of ${output} is ${JSON.stringify(line)}; it must match ${firstLine}`);
  if (entered === null || !Number.isFinite(mtimeMs)) {
    problems.push(`cannot verify freshness of ${output}: the time the job entered ${stage} or the file time is unknown`);
  } else if (mtimeMs < entered - SKEW_MS) {
    problems.push(`${output} is older than the ${stage} stage (written ${new Date(mtimeMs).toISOString()}, stage entered ${new Date(entered).toISOString()}): it is left from an earlier stage, round or run; write it again`);
  }
  return problems;
}

/** Intake and spec read the code only: the worktree must show no change and no commit beyond its base. */
export function sourceProblems(stage, { dirty, ahead }) {
  if (stageContract(stage).permission !== 'read') return [];
  if (typeof dirty !== 'boolean' || !Number.isInteger(ahead) || ahead < 0) return ['cannot verify the source: git gave no usable answer'];
  const problems = [];
  if (dirty) problems.push(`source changed before build: the worktree has uncommitted changes during ${stage}`);
  if (ahead > 0) problems.push(`source changed before build: the worktree has ${ahead} commit${ahead === 1 ? '' : 's'} beyond its base during ${stage}`);
  return problems;
}
