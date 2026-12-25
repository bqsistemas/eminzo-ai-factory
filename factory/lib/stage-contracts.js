// The contract of each stage the job worker owns (worker-first). The engine is the source of
// truth: the orchestrator, the hooks and every runtime adapter read this table instead of
// keeping their own copy. It reads no file: a kit install ships neither agents.json nor the
// generator templates. test/stage-contracts.test.js fails when the output file or the first
// line drifts from factory/templates/agents.json (`worker.stages`) and the stage roles in factory/roles/.
//
// permission: 'read' = read the code, write only the stage's output file;
//             'worktree' = write in the job's worktree plus the stage's output files.
// next: the transitions the worker's output leads to (the engine still decides which one).
const STAGES = {
  intake: {
    role: 'intake', inputs: ['issue.md'], output: 'intake.md', alsoWrites: [],
    firstLine: '^(ACCEPT|NEEDS-INFO|REJECT)( |$)', permission: 'read', next: ['spec', 'build', 'needs-info', 'rejected'],
  },
  spec: {
    role: 'spec-writer', inputs: ['issue.md', 'intake.md'], output: 'spec.md', alsoWrites: [],
    firstLine: '^# Spec: ', permission: 'read', next: ['build', 'spec-review'],
  },
  build: {
    role: 'builder', inputs: ['spec.md', 'round folder'], output: 'build.md', alsoWrites: ['plan.md'],
    firstLine: '^STATUS: (READY|BLOCKED)( |$)', permission: 'worktree', next: ['gate'],
  },
};

export const WORKER_STAGES = Object.freeze(Object.keys(STAGES));

export const isWorkerStage = (stage) => Object.hasOwn(STAGES, stage);

const CONTRACTS = Object.fromEntries(WORKER_STAGES.map((stage) => {
  const c = STAGES[stage];
  return [stage, Object.freeze({
    stage, ...c,
    inputs: Object.freeze([...c.inputs]), alsoWrites: Object.freeze([...c.alsoWrites]), next: Object.freeze([...c.next]),
  })];
}));

/** The frozen contract of a worker stage; any other stage is refused. */
export function stageContract(stage) {
  if (!isWorkerStage(stage)) throw new Error(`not a worker stage: ${stage}`);
  return CONTRACTS[stage];
}

// Fixed patterns, the same ones ensure-output executes; never a caller-supplied regex.
const FIRST_LINE = Object.fromEntries(WORKER_STAGES.map((stage) => [stage, new RegExp(CONTRACTS[stage].firstLine)]));

/** Whether `line` is a valid first line for the stage's output file. */
export function acceptsFirstLine(stage, line) {
  stageContract(stage);
  return typeof line === 'string' && FIRST_LINE[stage].test(line);
}
