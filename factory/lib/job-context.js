// Where a worker hook finds its job: the job folder the agent's first prompt names ("Job folder: ..."), the stage in that
// job's job.json, and the main checkout the folder is read from. Shared by ensure-output (the Stop hook) and stage-guard
// (the PreToolUse hook), so both resolve a job the same way. Folder values are accepted only as plain
// factory/jobs/<id>[/round-N] paths of the main checkout; anything else is ignored and never read.
import { isAbsolute, join, resolve } from 'node:path';

import { factoryRoot, readText } from './util.js';

const JOB_FOLDER = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)$/;
const ROUND_FOLDER = /^factory\/jobs\/(\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*)\/round-[1-9]\d*$/;

/**
 * A folder value of the prompt (`root` is the main checkout, factoryRoot() when not given) as the relative `factory/jobs/<id>[/round-N]` form: itself when it is
 * relative, or the tail of an absolute path that is exactly <main checkout>/<that tail>. Anything else is null.
 */
function relativeFolder(value, root) {
  if (!isAbsolute(value)) return value;
  const tail = /\/(factory\/jobs\/\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*(?:\/round-[1-9]\d*)?)$/.exec(value)?.[1];
  if (!tail) return null;
  try {
    return resolve(value) === resolve(root ?? factoryRoot(), tail) ? tail : null;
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
export function folders(transcriptPath, root) {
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
    const jobRel = job === undefined ? undefined : relativeFolder(job, root);
    const roundRel = round === undefined ? undefined : relativeFolder(round, root);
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

/** The stage in the job.json of a job folder of the main checkout; null when it cannot be read. */
export function jobStage(jobRel) {
  let text;
  try {
    text = readText(join(factoryRoot(), jobRel, 'job.json'));
  } catch {
    return null;
  }
  try {
    return JSON.parse(text ?? 'null')?.stage ?? null;
  } catch {
    // Fail open as with any unreadable job context, but say so: a corrupt job.json turns this check off.
    process.stderr.write(`factory output contract: ${jobRel}/job.json is not valid JSON; the stage check is skipped.\n`);
    return null;
  }
}


/**
 * The transcript of the agent a hook call belongs to: `agent_transcript_path` when the input has it, else the subagent file
 * Claude Code keeps next to the session transcript (`<session>/subagents/agent-<agent_id>.jsonl`), else null. The main
 * session's own transcript never identifies a job.
 */
export function agentTranscript(input) {
  if (typeof input?.agent_transcript_path === 'string' && input.agent_transcript_path) return input.agent_transcript_path;
  const { transcript_path: session, agent_id: agent } = input ?? {};
  if (typeof session !== 'string' || !session.endsWith('.jsonl') || typeof agent !== 'string' || !/^[\w-]+$/.test(agent)) return null;
  return join(session.slice(0, -'.jsonl'.length), 'subagents', `agent-${agent}.jsonl`);
}
