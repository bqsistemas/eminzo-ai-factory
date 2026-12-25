# 0001. Worker-first: one job worker for intake, spec and build

## Status

accepted

Date: 2026-12-19

Enforced by: `test/stage-contracts.test.js`, `test/runtimes.test.js`, `test/provider-parity.test.js`, `test/size-limits.test.js`

Validation: `docs/worker-first/validation.md`

## Context

- Today intake, the spec writer and the builder are three agents. Each starts cold and re-reads what the previous one already learned, so every handoff costs tokens and loses detail.
- A trial on the archived `dev` branch (job 133, worker mode) cost $1.05. Two comparable classic jobs cost $3.76 and $4.10. That is one job, not a controlled comparison.
- The engine (`factory/lib/job.js`) already owns the stages, the transitions and the output checks. The agents never move a job.
- Claude Code and Codex must both run the factory, and other runtimes may come later. Their abilities differ: Codex has no factory hooks today and no proven way to continue a subagent (`docs/worker-first/audit.md`).

## Decision

1. One worker per job does intake, then spec, then build in every round. It reuses its session when the runtime allows. Worker-first is the only mode: there is no flag and no classic path.
2. The reviewers and the approver stay separate agents. The worker never approves its own work and never moves the job.
3. The engine declares a contract for each worker stage (`factory/lib/stage-contracts.js`): role, inputs, output file, first line, permission and next stages. The role, output and first line come from `factory/templates/agents.json`, so a role is still declared once. The orchestrator, the hooks and the runtime adapters read this table and keep no copy of their own.
4. The roles stay in `factory/roles/`, one file per stage. At the start of each stage, the orchestrator gives the worker the full role of that stage. The worker's own definition stays small and never embeds the three roles.
5. Each runtime declares its capabilities (`factory/lib/runtimes.js`) as true, false or unverified. An unverified capability counts as missing until a live probe confirms it. The capabilities decide how the worker is continued (`send-message` or `fresh-with-resume`) and guarded (`hooks` or `compensated`).
6. The engine checks every stage output, whatever the runtime. Where a runtime cannot apply a critical restriction preventively, the plan names a compensation for it. Otherwise the job is refused.
7. Session context is an optimization. A job is always recoverable from its files.

## Consequences

- Spec and build lose their independence. The checks that remain are the spec criteria validation, the optional spec review, the gate and the independent reviewers.
- Hooks must become stage-aware: today `ensure-output` binds one file per agent and only `protect-tests` reads `job.stage`.
- Cost by role becomes cost by stage. A single worker transcript must be split by stage windows, and marked unattributed when it cannot be split.
- `intake.md` and `spec.md` are never rotated today, so a worker that is recovered could be credited with an old file. The engine must reject stale outputs.
- Adding a runtime means a capability declaration, its agent template and its generated skill. The engine and the roles do not change.
