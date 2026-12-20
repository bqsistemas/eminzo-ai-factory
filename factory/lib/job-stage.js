// The stage of a job as the hooks of the job worker see it. The worker is one agent for intake, spec and build, so
// its output contract (ensure-output) and its shell (read-only-bash) depend on the stage in job.json, read live
// each time: the same transcript is checked against intake.md, then spec.md, then build.md.
import { join } from 'node:path';

import { factoryRoot, readText } from './util.js';

/** The file the worker writes in each stage, and the first-line contract it must meet (one of ensure-output's fixed contracts). */
export const WORKER_STAGES = Object.freeze({
  intake: { file: 'intake.md', pattern: '^(ACCEPT|NEEDS-INFO|REJECT|CLARIFY)( |$)' },
  spec: { file: 'spec.md', pattern: '^# Spec: ' },
  build: { file: 'build.md', pattern: '^STATUS: (READY|BLOCKED)( |$)' },
});

/** The worker stages where the shell is read-only: the worker writes no code before the build. */
export const READ_ONLY_STAGES = Object.freeze(['intake', 'spec']);

const JOB_FOLDER = /^factory\/jobs\/\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The worker stage a job stage belongs to (`spec-review` counts as spec), or null when the worker has no work there. */
export function workerStageOf(stage) {
  const name = stage === 'spec-review' ? 'spec' : stage;
  return typeof name === 'string' && Object.hasOwn(WORKER_STAGES, name) ? name : null;
}

/**
 * The `stage` of job.json in a job folder (`factory/jobs/<id>`, relative to the main checkout), or null when it cannot be read.
 * Anything that is not a plain job folder is never read.
 */
export function jobStageOf(jobFolder, root) {
  if (typeof jobFolder !== 'string' || !JOB_FOLDER.test(jobFolder)) return null;
  try {
    const text = readText(join(root ?? factoryRoot(), jobFolder, 'job.json'));
    const stage = text === null ? null : JSON.parse(text)?.stage;
    return typeof stage === 'string' ? stage : null;
  } catch {
    return null;
  }
}
