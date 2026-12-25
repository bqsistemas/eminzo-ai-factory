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

const MARKER = /^<!-- attempt: (\d+\/[a-z-]+\/\d+) -->$/;
const MARKER_TAIL = /\n*<!-- attempt: \d+\/[a-z-]+\/\d+ -->\s*$/;

/** The `n/stage/round` tag a stage output ends with (`<!-- attempt: n/stage/round -->` as its last non-empty line), or null. */
export function attemptMarker(text) {
  const last = String(text ?? '').trimEnd().split('\n').at(-1)?.trim();
  return MARKER.exec(last ?? '')?.[1] ?? null;
}

/** `text` without its trailing attempt marker: what the engine posts, parses or passes on is the worker's own text. Null stays null. */
export const stripAttemptMarker = (text) => (typeof text === 'string' ? text.replace(MARKER_TAIL, text.match(MARKER_TAIL)?.index === 0 ? '' : '\n') : text);

/**
 * What is wrong with the output of `stage`: `line` is its first line (null when the file is missing), `mtimeMs` its
 * modification time, `entered` from enteredAt, `marker` from attemptMarker and `attempt` the job's current `n/stage/round` tag
 * (undefined for a job from before attempts: it keeps the freshness rule alone). Returns the list of problems, empty when good.
 */
export function outputProblems(stage, { line, mtimeMs, entered, marker = null, attempt }) {
  const { output, firstLine } = stageContract(stage);
  if (line === null) return [`${output} is missing`];
  const problems = [];
  if (!acceptsFirstLine(stage, line)) problems.push(`the first line of ${output} is ${JSON.stringify(line)}; it must match ${firstLine}`);
  if (entered === null || !Number.isFinite(mtimeMs)) {
    problems.push(`cannot verify freshness of ${output}: the time the job entered ${stage} or the file time is unknown`);
  } else if (mtimeMs < entered - SKEW_MS) {
    problems.push(`${output} is older than the ${stage} stage (written ${new Date(mtimeMs).toISOString()}, stage entered ${new Date(entered).toISOString()}): it is left from an earlier stage, round or run; write it again`);
  }
  if (attempt !== undefined) {
    if (marker === null) problems.push(`${output} does not end with <!-- attempt: ${attempt} -->: it is not the output of the current worker attempt`);
    else if (marker !== attempt) problems.push(`${output} is from attempt ${marker}, the current one is attempt ${attempt}: an earlier worker, stage or round wrote it; write it again`);
  }
  return problems;
}
