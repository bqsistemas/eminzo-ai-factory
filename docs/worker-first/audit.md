# Worker-first audit: how main runs a job today

Read on 2026-12-19 from `main` at 1a712c7. This is the baseline that worker-first replaces. File references are approximate; re-check them before editing. `J` = `factory/lib/job.js`. What was verified on the worker-first branch is in `docs/worker-first/validation.md`.

## Normal path

1. **intake**: the orchestrator spawns `eminzo-intake` with the block printed by `job <id> prompt`. The agent reads `issue.md` and writes `intake.md`.
   - `intake.md` has 4 lines: a decision (`ACCEPT|NEEDS-INFO|REJECT`), `RISK:`, `SURFACES:` and `RESCOPED:`. An optional 5th line is `SIZE:`. It may add a `## Repositories` section (`parseIntake`, `factory/lib/intake.js`).
   - `job <id> to spec|build|needs-info|rejected` runs `acceptIntake` (J ~2142). It creates the worktree, posts the intake comment, routes the models and decides the lane.
2. **spec**: `eminzo-spec-writer` writes `spec.md`, whose first line is `# Spec: `.
   - `spec>build` runs `assertSpecCriteria`. It refuses only when the spec has no valid `AC-n`.
   - It then runs the plan and guidance checks and the optional spec review, which approves the spec by its sha256.
3. **build**: one named agent per job, `eminzo-builder-<id>`. It writes `build.md` (`STATUS: READY|BLOCKED`) and `plan.md`.
   - Claude continues the builder across rounds with `SendMessage`.
   - Codex starts a fresh builder every round, with a `Resume:` line.
4. **gate**: the gate runs the checks itself, then `review` with the routed lenses, then `approve`. A `CHANGES` verdict goes back to `build` with `round + 1` (`nextRound`).

Transitions: `TRANSITIONS` (J ~2911) holds one handler per `from>to`. `stage_log` (`{stage, round, at}`) is appended in `saveJob` (`index-db.js` `appendStageLog`).

## XS path

- **When:** `decideLane` (`route.js` ~79) picks xs only if all of these hold:
  - intake says `SIZE: xs` and `RISK: low`;
  - the surfaces are `none` or `ui`;
  - no related repository has `change` access;
  - `config.lanes.xs` has `spec: false`;
  - the provider has an xs builder and an xs reviewer.
- **What it skips:**
  - `intake>build` goes straight to build, with no spec stage. The builder reads the `## Scope` of `intake.md` (`Lane: xs`, `Spec:` prompt lines).
  - Only the `code` reviewer runs, and the approver is a script.
- **Limits:** `assertXsLimits` checks them at `build>gate` and at `approve>merging`. A job may change at most 2 non-test files, with no added or deleted files and no engine, manifest or CI paths.
- **Promote:** `job <id> promote` moves the job to `normal` and back to `spec`, with `promoted_from: xs`. The xs round counts as round 1. An xs job never returns to xs.

## Models

- At `job new`, `stageModels(config, provider)` runs with risk `medium`, and `agents` is `null`.
- At intake accept, `job.agents = route(...)` picks the builder and reviewers, and `job.models = { ...stageModels(risk), ...agents }`.
- The worker needs a `worker` model key and a rule for model changes after intake (worker-first plan §8).

## Agent generation

- The source is `factory/roles/*.md` plus `factory/templates/agents.json` (file, regex, tools, model, scope, rules, flags).
- `npm run sync-agents` (`cli/scripts/sync-agents.mjs` → `cli/src/adapters.js`) writes `.claude/agents/eminzo-*.md` (thin wrappers with hooks) and `.codex/agents/eminzo-*.toml`. `--check` fails on drift.
- The installed CLI rewrites `factory/bin/<cmd>` to `eminzo <cmd>` and embeds the role body (`claudeAgent`, `codexAgent`). `assertNoEnginePath` fails if `factory/bin` survives the rewrite.
- A kit install does not ship `factory/templates/agents.json` or the agent templates (`KIT_EXCLUDE` in `cli/src/installer/kit.js`). Engine code must not read them at runtime. That is why `stage-contracts.js` declares its own table, with a drift test against `agents.json`.

## Guards

| Hook | Script | Roles | Knows the stage? |
|---|---|---|---|
| Stop `ensure-output <file> <regex>` | `factory/lib/ensure-output.js` | all 8 | no: one file per agent |
| PreToolUse `protect-tests` (Edit/Write) | `factory/lib/protect-tests.js` | builder | only for the multi-repo rule |
| PreToolUse `guard-tests` (Bash) | `factory/lib/guard-tests.js` | builder | no |
| PreToolUse `read-only-bash` (Bash) | `factory/lib/read-only-bash.js` | spec-writer | no |

- Intake and the reviewers have no PreToolUse hook. Their `tools:` list and their role text are their only limits.
- The hooks live in each agent's frontmatter. A single worker needs one stage-aware hook set.

## Runtime evidence

| Capability | Claude Code | Codex CLI 0.177.4 |
|---|---|---|
| continue a subagent | yes, `SendMessage` to `eminzo-builder-<id>` | unverified; the skill starts a fresh builder per round |
| parallel agents | yes | yes, the reviewers run in parallel (`docs/codex.md`) |
| preventive hooks | yes, per agent | unverified. `codex features list` shows `hooks` as stable, and `.codex/hooks.json` only has terminal-attention hooks. `docs/codex.md` still says Codex has no hooks |
| stop hooks | yes | unverified, same as above |
| tool restrictions | yes, `tools:` | no; the `.toml` profiles have no tool list |
| metrics | transcripts (`cost.js`) | rollouts (`codexJobCost`) |

A live probe of Codex hooks inside subagents, and of continuing a subagent, decides whether these capabilities stay unverified (worker-first PR 3).

## Isolation

The build stage writes code, so it is isolated by an OS sandbox, not by reading the shell command (a static reading cannot see where `python -c`, `rsync` or a script saved in /tmp will write). The engine defines the policy (`factory/lib/isolation.js`, `job <id> isolation` prints it) and each runtime applies it:

- **Writable:** this job's worktrees (the main one and those of its other repositories), this stage's artifacts in the main checkout (`build.md`, `plan.md`), the OS temp folders and the caches `sandbox.writable` of `factory/config.json` names (absolute or `~/` paths; empty by default, no implicit home cache). Everything else is read-only: the main checkout, other jobs' worktrees and folders, `.git`. Reads and the network stay open.
- **Per job:** every wrapped call carries its own job's policy, so two workers of one orchestrator session cannot write each other's worktree.
- **Git:** worktrees share metadata with the main checkout, so the sandbox grants no write on `.git`. `git status/diff/log` work; commits, pushes and merges do not. `job <id> publish [<message>]` runs outside the sandbox, at build only: it checks each worktree is on `factory/<id>` in the right repository (a rewritten `.git` pointer is refused), commits without git hooks, refuses protected tests and AI attribution, pushes `factory/<id>` without force and, for a job of one repository, opens the draft PR if there is none. The Claude hook lets exactly `factory/bin/job <this-id> publish ['<message>']`, `eminzo job <this-id> publish ...` and `... building <name>` run unwrapped (recognized by exact spelling, no shell syntax, and rewritten to the main checkout's own engine, never a copy in the worktree). Any other build Bash is wrapped.
- **Execution directory:** the worker is a background subagent, so its shell starts in the main checkout. The hook, not the worker, picks the directory: a session cwd already inside one of the job's worktrees is kept; a cwd in the main checkout becomes the job's worktree (for a job of several repositories, the active one that `job <id> building <name>` recorded in `job.json`, never the primary by default). `cd` outside the worktree and writes to the main checkout stay blocked by the sandbox. The test-suite guard and the sandbox plan see this effective directory. A bad cwd, another job's worktree, a folder outside the checkout, a missing worktree, or several repositories with no valid active one are denied; nothing runs unsandboxed or in the main checkout. macOS runs `(cd '<worktree>' && sandbox-exec ...)`; Linux uses `bwrap --chdir '<worktree>'`.
- **No sandbox, no shell:** the hook probes the sandbox before every build call (a no-op must run, a write into the main checkout must fail). A missing tool, an unsupported OS or a failed probe denies the command; there is no opt-out.
- **Complements, does not replace:** the Edit/Write path guards, protect-tests, the engine's close check on every transition, and the worktree snapshot of the read-only stages (spec, and intake once a worktree exists), compared with the state at stage entry (`job <id> rebaseline` re-takes it when a job has none). The main checkout is not snapshotted: a person may work in it.

| Runtime / OS | Status | How it was verified |
| --- | --- | --- |
| Claude Code, macOS | verified | `sandbox-exec` with an SBPL profile, run for real in `test/build-isolation.test.js`: write allowed in the job worktree, denied in the main checkout, in another job's worktree and in a folder outside the temp folders; bash, python, node and perl children inherit it; `node --test` runs; two jobs in parallel; `publish` commits and pushes to a local bare remote |
| Claude Code, Linux | implemented, not run | `bwrap` command is built and unit-tested (`--ro-bind / /`, binds for the writable set); the real tests skip when `bwrap` is missing, as on the machine that wrote them |
| Codex, macOS | sandbox verified, per-subagent use unverified | `codex sandbox -c sandbox_mode="workspace-write" -c sandbox_workspace_write.writable_roots=[...]` (codex-cli 0.177.4, no model run) honors the policy and children inherit it (`test/isolation.test.js`). `.codex/agents/*.toml` and `codex exec --sandbox` could not be checked without a model run, so `osSandbox` is `unverified` and counts as missing |
| Windows | not supported, pending validation | no sandbox tool is wired; build Bash is denied |

**The engine refuses to start build without a verified sandbox:** every transition into build, and `job <id> worker` at build, is refused with "build needs a verified OS sandbox for <provider>" when the runtime's `osSandbox` capability is not true. Today that means a Codex job cannot enter build until its per-subagent sandbox is verified with a live model run.

**The live probe at build entry.** A true capability is not enough: the same adapter probe the hook runs (`checkSandbox` in `factory/lib/sandbox.js`) also runs at every transition into build (after the stage close check, so a close-check refusal is never hidden) and at `job <id> worker` at build. Failure modes, each with its own reason in the refusal: the sandbox tool is missing (`sandbox-exec` on macOS, `bwrap` on Linux); the probe cannot run a command, which usually means the engine itself runs inside another sandbox (run the orchestrator outside Claude's or Codex's own sandbox) or, on Ubuntu 24.04 and later, that unprivileged user namespaces are blocked for `bwrap` (an AppArmor policy); the sandbox starts but does not block a write into the main checkout; the OS has no sandbox (Windows). Cost: 2 process spawns per build entry or worker call (about 70 ms on macOS), plus 2 per build Bash call in the hook.

**Codex until it is verified.** `job new` (including a `default_provider` of codex), `job new --provider codex` and `job <id> provider codex` are refused with "codex cannot build yet: its OS sandbox is not verified"; the same capability unblocks them when `osSandbox` becomes true. A job already at build whose provider has no verified sandbox gets no worker: the refusal names the way out, `job <id> provider claude`, or parking it with `job <id> to needs-human`. A build worker that reports `STATUS: BLOCKED os-sandbox: <reason>` is parked with `needs-human`; `job <id> promote` refuses it.

**The test-only override.** `EMINZO_TEST_RUNTIME_CAPS=codex:osSandbox` grants a capability only when `NODE_TEST_CONTEXT` is set (`node --test` sets it), `FACTORY_ROOT` is set and its real path is inside the real path of the OS temp folder (itself at least two path segments deep). A real repository is never under the temp folder, so the variable cannot reach one.

Residual limits (the sandbox restricts writes, nothing more):
- The network, credentials (`~/.ssh`, `gh` auth) and IPC stay open, so a worker could still `git push` or call `gh` outside `publish`. Backstops: the gate, the reviewers and branch protections of the remote.
- The temp folders are shared between jobs (and with the rest of the machine): one job can read or overwrite another's temp files.
- Linux binds `build.md` and `plan.md` only when they already exist (the Write tool still writes them), and bwrap runs without a pid namespace.
- Claude's native `/sandbox` nests badly with `sandbox-exec`: the probe fails and the shell is denied (fail closed).
- The edit tools are path-guarded, including a refusal to write `<worktree>/.git`; they are not in the sandbox.

- **Hook failure:** the stage-guard hook is registered with `onFailure: block`. Without it Claude Code runs the original command, unsandboxed, when the hook crashes (exit 1) or times out (verified on Claude Code 2.1.353). A normal `updatedInput` rewrite still runs, and no `permissionDecision` is needed in auto mode. The sandbox probe also fails closed when the effective directory does not exist.
- **Untrusted project folders:** Claude Code skips the frontmatter hooks of an agent whose definition comes from an untrusted project folder ("Skipping frontmatter hooks for agent ... not trusted"). The worker is installed user-level (`~/.claude/agents`), which is not subject to that; a project-level `eminzo-worker.md` in an untrusted folder would run without the guard. Documented only; there is no mechanism for it.

Limits: Edit, Write and the other tools that do not go through Bash are not in the sandbox (the path guards cover them); Claude's own native `/sandbox` is session-wide and cannot be scoped to one subagent, and a sandbox started inside it fails the probe, which denies the shell; Linux binds need existing files, so a `build.md` not written yet is not writable from Bash (use Write); Codex lists directories, so its writable root is the whole job folder, `job.json` included (the engine's check validates the stage output); `git merge` and rebases in the worktree need the engine or the orchestrator (the builder writes `STATUS: BLOCKED`); the sandbox is a kernel-level write restriction, not a secrecy one.

## Recovery

Every `job <id> worker started <reason>` starts an execution attempt: `job.attempt = {n, stage, round, reason, at}`, `n` counting
every worker the job ever started (`worker_sessions` keeps only the last 20 records). `job <id> prompt` prints
`Attempt: <n>/<stage>/<round> (end the output file with <!-- attempt: <n>/<stage>/<round> -->)` after the Stage and Resume lines (stage
and round are the job's when the prompt is printed), and the stage output must end with that marker. `job <id> check` and every transition out of a worker stage refuse an output with no marker or another attempt's
marker, so a late write from a lost or replaced worker, or an output of another stage or round (same `n`, kept session), never closes the stage. The mtime-after-stage-entry rule still applies on top.
A kept session keeps its attempt across stages; a fresh worker (lost-session, recovery, model-escalation, runtime, stage) gets the next
one, so the orchestrator runs `worker started` before `prompt`. `job new` starts the job at attempt 0, so skipping `worker started` does not fall back to the mtime rule. Migration: a job with no
`attempt` field (created before this change) keeps the mtime rule alone; its first `worker started` turns the binding on. `worker started`
is refused outside intake, spec and build. The marker is stripped from the text the engine posts to GitHub or parses (spec review, intake
comment, plan, approver facts, learnings). A repeated `worker started` bumps `n` again: the earlier prompt is then refused, a safe failure.
A provider switch, an xs promotion, a rework and a revise-spec do not bump `n` (the stage and round binding covers them); after a switch
the orchestrator records `worker started runtime`.

Verified (test/worker-recovery.test.js): for pending intake, pending spec, initial build, build after a failed gate and build after
reviewer findings, a `lost-session` and a `recovery` start gives attempt n+1, keeps the round, names the right `Resume:` files, refuses
the old attempt's output, accepts the new one and posts nothing on GitHub; a needs-human park and resume, and a model escalation
(`worker` says `session: new (model-escalation)`), do the same; two jobs keep separate attempts, sessions and files; `prompt --with-role`
gives a compacted worker its stage, role and attempt. `lost-session` and `recovery` are the orchestrator's decisions, so
`job <id> worker` still prints `keep` for them: only first, runtime and model-escalation come from the plan. Not covered: a worker
that omits the marker is refused, but nothing stops a live worker from copying another attempt's marker (the engine binds, it does not
authenticate).

## Metrics

The worker's consumption is attributed by stage and round, never estimated. `job <id> sync` writes it next to the old per-role totals (`cost_by_agent.by_role` and `by_round` keep their shape and the worker total stays); jobs from before the worker have none of the new keys.

| Key | What it holds | Where it comes from |
| --- | --- | --- |
| `cost_by_agent.by_stage` | `[{stage, round, tokens:{input, output, cache_read, cache_write}, cost, model, runtime, worker, sessions, attempt?}]`, one entry per stage, round, model, worker and attempt. `worker` is the Claude agent id (`agent-<id>.jsonl`) or the Codex rollout id; `sessions` are the unique session ids (Claude `sessionId` of the transcript lines, Codex `session_meta.id`); `attempt` is named only when `job.attempt` and `worker_sessions` tell which attempt was running at that time (Claude only) | Claude: each assistant message of the worker transcript, by its timestamp, falls in a `stage_log` window `[entry.at, next entry.at)`. Codex: a per-stage worker's prompt names its `Stage:` (and a build round; intake and spec are round 0, as in the `stage_log`), and all its usage goes there and into `by_role.worker` |
| `cost_by_agent.unattributed` | `{tokens, cost}` | what no worker window covers |
| `time_by_stage` | `[{stage, round, wall_minutes, active_minutes}]` (`job <id> sync`; `profile` stores it with `time_by_kind`; also for Codex jobs) | wall: the `stage_log` windows, no transcript needed (null while the last window is open); active: the worker's busy time inside the intake, spec and build windows (null with no worker transcript) |
| `job metrics --json` `worker_continuity` | `{jobs, recreations, by_reason}` | `attempt.n - 1` per job (a job from before attempts: its `worker_sessions` minus one) and the reasons of the retained sessions |

Unattributed, not estimated:
- a message with no or an unreadable timestamp, before the first window, or inside a stage the worker does not own (gate, review, approve, ...);
- a message in a window whose start or end is unknown (an entry with a missing, unreadable or backwards time, or a seeded null): that window attributes nothing and the others still do; a job with no `stage_log` attributes nothing;
- a Codex worker whose prompt has no `Stage:` line.

Usage with no price at all is still stored by stage (tokens kept, cost null). An unknown price is `null` (shown as `n/a`), never `$0.00`, and Codex "not reported" stays null. The model is the one each message reports, so a model change adds an entry and never rewrites an earlier stage. Reviewers and the approver keep their roles: only the worker's own transcript is split, so nothing is counted twice, and parallel reviewers are never inside a worker window. The dashboard shows the split on the build card (`worker $1.50 (intake $0.25, spec $0.30, build r1 $0.70, unattributed $0.05)`) and the old line when a job has no `by_stage`.

Limits: `worker_sessions` keeps the last 20 records, so `worker_continuity.by_reason` covers only those while `recreations` (from the attempt counter) stays exact, and the two can differ; timestamps of the transcript and `stage_log` come from the same machine and are compared as they are, with no skew margin; the job snapshot sent to the web (`job-snapshot-v1`) does not carry the new keys, because its allowlist is a contract with the web.

## Gaps the worker must close

| Gap | PR |
|---|---|
| No stage-aware Stop or PreToolUse hook | 3 |
| `intake.md` and `spec.md` are never rotated or checked for staleness; only `build.md` and `decision.md` are | 4 |
| `job.models` has no `worker` key | 3 |
| Cost is attributed by role (`FILE_ROLE`, `STAGE_ROLES` in `factory/job-files.js`); one worker is one bucket | 5 |
| Codex has no proven continuation and no factory hooks | 3 (probe) |
| Skills are 8,281 words (Claude) and 6,482 (Codex) | 5 |

## Tests that pin today's behavior

- **Transitions and stages:** `job`, `pipeline-graph`, `index-db`, `job-snapshot`.
- **Output contracts:** `ensure-output`, `ensure-output-job-folder`, `role-contract`, `role-readable`.
- **Rounds:** `job-build-md-round`, `job-lens-rounds`, `handoff`.
- **Prompts:** `job-prompt-absolute`, `job-prompt-context`, `job-prompt-repos`.
- **XS lane:** `lane-xs`, `lane-xs-limits`, `lane-xs-promotion`, `lane-xs-approve-binding`.
- **Routing:** `route`, `risk-models`, `codex-routing`, `job-provider-switch`.
- **Generation:** `sync-agents`, `cli-build`, `cli-commands`, `codex-factory`.
- **Guards:** `protect-tests`, `protect-tests-repos`, `protect-tests-context`, `guard-tests`, `read-only-bash`.
- **Cost:** `cost`, `cost-by-agent`, `codex-cost`, `job-files`.

The full suite runs once, at the end of the plan (decided 2026-12-19). Each PR runs its own tests and the regressions it touches.
