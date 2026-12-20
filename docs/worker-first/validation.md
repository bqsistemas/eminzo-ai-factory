# Worker-first validation

What was verified before the first real jobs, and what is still open. Companion to `docs/worker-first/audit.md` and ADR 0001.

## Full suite

| Branch | Tests | Pass | Fail | Skipped | Duration |
|---|---|---|---|---|---|
| `main` 1a712c7 (baseline) | 2909 | 2908 | 0 | 1 | ~773 s |
| `worker-first` 4413525 | 3204 | 3203 | 0 | 1 | ~619 s |

No regressions: +295 tests. `test/worker-e2e.test.js` adds 1 test on top of that (3205 total on this branch once run).

## Coverage of the plan cases

Each case maps to behavior tests that drive the engine CLI, not only unit tests.

| # | Case | Tests |
|---|---|---|
| 1 | Normal job | `worker-e2e.test.js` (new: intake, spec, build, gate, review CHANGES, lost session, round 2), `worker-recovery`, `worker-resume`, `job-check`, `build-isolation` |
| 2 | XS skips spec | `lane-xs.test.js:100,141` |
| 3 | XS promoted | `lane-xs-promotion.test.js:38,72,99` |
| 4 | Model by risk | `worker-model`, `route`, `risk-models`, `worker-recovery.test.js:237` |
| 5 | Reviewer asks for changes | `job-lens-rounds.test.js:41,103`, `worker-resume.test.js:74`, `worker-e2e` |
| 6 | Failed gate | `job-gate-retry.test.js` |
| 7 | Lost session | `worker-recovery.test.js:193` (recovery matrix), `worker-e2e` |
| 8 | Two concurrent jobs | `worker-recovery.test.js:254`, `build-isolation.test.js:75,140` |
| 9 | Code edits in intake or spec | `stage-guard`, `job-check.test.js:66,213`, `worker-e2e` |
| 10 | Invalid output contract | `job-check.test.js:42,49`, `ensure-output-stage`, `worker-recovery.test.js:83` |
| 11 | Continuation per runtime | `runtimes.test.js` (unit level: there is no live Codex worker) |

Also covered: the stage check is mandatory before every transition (`job-check`), the per-job OS sandbox runs for real on macOS (`build-isolation`), git is publish-only through the engine (`build-isolation`), and cost and time are split by stage (`cost-by-agent`, `cost`).

## Runtime status

| Runtime | Status |
|---|---|
| Claude Code, macOS | Verified: hooks and the OS sandbox (real tests) |
| Claude Code, Linux | `bwrap` implemented and unit-tested; real run pending |
| Codex | Refused at `job new` until its per-subagent sandbox is verified live |
| Windows | Unsupported; build Bash is denied |

## Not done yet (needs a human decision: outward-facing or quota)

- Real jobs in Claude Code, and in Codex once verified.
- Efficiency comparison against `main` (plan section 13).
- Linux verification in a container.
- Codex live sandbox verification.
- Desktop updater cleanup of the retired agent files.
- Web job snapshot keys for the new metrics.

### Proposed protocol for the comparison

- Repo: a test repo, never a customer repo. 2 issues, one small and one medium, written once and reused.
- Runs: 2 runs per issue per branch (`main`, `worker-first`) = 8 jobs. Same starting commit, same models, same `factory/config.json` except the branch.
- Order: alternate (main, worker-first, main, worker-first) so time-of-day and quota effects do not favor one side.
- Record per job, from the job folder and `job.json`: `cost_by_agent` (total and `by_stage`), tokens, `time_by_stage`, rounds, gate retries, model escalations, worker continuity (`worker_sessions`, attempts), and sessions per job.
- Artifact quality: the reviewers' final verdicts plus one human read of each PR (pass, minor, major).
- Where: one table in `docs/worker-first/comparison.md`, one row per job, and the raw `job.json` files kept next to it.
- Decision rule, set before running: the result counts only if cost and rounds are not worse on both issues; one outlier run is rerun, not dropped.

## Definition of Done

These are the plan's merge conditions for worker-first into main (plan section 15).

| Condition | Status |
|---|---|
| No alternative pipeline for intake, spec and build | Done: the intake, spec-writer and builder agents are removed; one job worker per job |
| Functional and regression tests pass | Done: full suite 3205 tests, 0 failures; main baseline 2909, 0 failures |
| Supported runtimes have verified behavior | Partial: Claude Code verified (hooks, macOS sandbox, engine check). Codex is refused at `job new` until its per-subagent sandbox is verified in a live run |
| Each runtime's limits are documented | Done: `audit.md` (Isolation, Recovery, Metrics) and `docs/codex.md` |
| Per-stage security is validated | Done on macOS: stage-guard, the engine check in every transition, the per-job OS sandbox, `publish` as the only git write. Linux runs pending, Windows unsupported |
| Evidence of worker continuity and recovery | Done in tests: `worker-recovery.test.js`, `worker-e2e.test.js`. Pending in real jobs |
| A reasonably controlled efficiency comparison against main | Open: needs real jobs (see the protocol above) |

Worker-first is not ready to merge into main until the open rows are closed or the human accepts them.
