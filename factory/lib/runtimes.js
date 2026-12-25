// What each agent runtime can do for the job worker (worker-first), and the plan the
// orchestrator follows with it. A capability is true, false or 'unverified'; an unverified one
// counts as missing until a live probe confirms it. There is one pipeline: a runtime changes how
// the worker is continued and guarded, never what the engine requires.
//
// Evidence (2026-12-19, docs/worker-first/audit.md):
// - Claude Code: one named subagent per job, continued with SendMessage; per-agent Stop and
//   PreToolUse hooks; a `tools:` list per agent; transcripts give tokens and cost.
// - Codex CLI 0.177.4: `hooks` is a stable feature and this repo uses session hooks, but no factory
//   guard runs as a Codex hook yet; `multi_agent` subagents run in parallel; continuing a subagent
//   and per-agent tool lists are not used here. Rollouts give tokens.
// - osSandbox: a write sandbox per job at build (isolation.js). Claude: the stage-guard hook wraps each build Bash call in the OS
//   sandbox (macOS sandbox-exec verified; Linux bwrap implemented, not run here); the hook probes it before every call and denies
//   the shell when it does not work. Codex: its own `workspace-write` sandbox honors the policy (verified with `codex sandbox`,
//   2026-12-20), but applying it to one subagent per job from an agent profile could not be verified without a model run: unverified.

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sep } from 'node:path';

export const CAPABILITIES = Object.freeze([
  'continueSession', 'continueSubagent', 'parallel', 'preToolHooks', 'stopHooks', 'toolRestrictions', 'metrics', 'osSandbox',
]);

const declare = (capabilities) => Object.freeze({ capabilities: Object.freeze(capabilities) });

export const RUNTIMES = Object.freeze({
  claude: declare({
    continueSession: true, continueSubagent: true, parallel: true,
    preToolHooks: true, stopHooks: true, toolRestrictions: true, metrics: true, osSandbox: true,
  }),
  codex: declare({
    continueSession: 'unverified', continueSubagent: 'unverified', parallel: true,
    preToolHooks: 'unverified', stopHooks: 'unverified', toolRestrictions: false, metrics: true, osSandbox: 'unverified',
  }),
});

function runtime(name) {
  if (!Object.hasOwn(RUNTIMES, name)) throw new Error(`unknown runtime: ${name}`);
  return RUNTIMES[name];
}

/** A test fixture: under `node --test` (NODE_TEST_CONTEXT) and with the factory root inside the OS temp dir, never a real repository. */
function testFixture() {
  // The engine's root is FACTORY_ROOT (or the git common dir), never the cwd: a missing FACTORY_ROOT is never a fixture.
  if (!process.env.NODE_TEST_CONTEXT || !process.env.FACTORY_ROOT) return false;
  try {
    const tmp = realpathSync(tmpdir());
    if (tmp.split(sep).filter(Boolean).length < 2) return false; // a temp dir of `/` or one segment would cover real repositories
    const root = realpathSync(process.env.FACTORY_ROOT);
    return root.startsWith(tmp + sep);
  } catch {
    return false;
  }
}

/**
 * The capabilities a runtime really has: an unverified one is false. In a test fixture only (see testFixture), the variable
 * EMINZO_TEST_RUNTIME_CAPS ("codex:osSandbox,...") grants a capability, so tests of a runtime's own behavior can run without its sandbox.
 */
export function capabilities(name) {
  const declared = runtime(name).capabilities;
  const granted = testFixture() ? String(process.env.EMINZO_TEST_RUNTIME_CAPS ?? '').split(',') : [];
  return Object.fromEntries(CAPABILITIES.map((cap) => [cap, declared[cap] === true || granted.includes(`${name}:${cap}`)]));
}

// The critical restrictions a preventive hook enforces in Claude Code, and what replaces each
// one where the runtime has no such hook.
const COMPENSATIONS = Object.freeze([
  { restriction: 'no-source-writes-before-build', by: 'a read-only sandbox for intake and spec, and the engine refuses the stage when the worktree changed' },
  { restriction: 'no-test-suite-in-build', by: 'the role text, and the gate runs the suite itself' },
  { restriction: 'stage-output-before-stop', by: 'the engine checks the stage output when the orchestrator closes the stage' },
].map((c) => Object.freeze(c)));

/**
 * How the orchestrator runs the job worker on a runtime:
 * - continue: 'send-message' keeps one session per job; 'fresh-with-resume' starts a new worker
 *   whose prompt carries a `Resume:` line built from the job files. The worker is a subagent of
 *   the orchestrator, so only `continueSubagent` decides this; `continueSession` is the
 *   orchestrator's own session resume, used when the person reopens a lost session.
 * - guards: 'hooks' when preventive and stop hooks enforce the stage policy, else 'compensated'.
 * - engineCheck: always true; the engine validates every stage output, hooks or not.
 */
export function workerPlan(name) {
  const caps = capabilities(name);
  const hooked = caps.preToolHooks && caps.stopHooks;
  return Object.freeze({
    runtime: name,
    continue: caps.continueSubagent ? 'send-message' : 'fresh-with-resume',
    guards: hooked ? 'hooks' : 'compensated',
    engineCheck: true,
    compensations: hooked ? Object.freeze([]) : COMPENSATIONS,
  });
}
