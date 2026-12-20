# Worker-first audit: how main runs a job today

Read on 2026-12-19 from `main` at 1a712c7. This is the baseline that worker-first replaces. File references are approximate; re-check them before editing. `J` = `factory/lib/job.js`.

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
