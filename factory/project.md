# Project context

Every factory agent reads this before working. Keep it short and current; update it
when stack, commands, workflows or modules change. Follow `factory/templates/project.md`.
The gate reports uncovered added/moved modules as a non-blocking freshness warning.

## Snapshot

- 2026-11-17: after engine release 0.2.3 (CLI `@eminzo/factory`, published on npm); no local
  factory jobs yet. Setup refreshed this file. Run `/eminzo-factory setup` to refresh it again
  and create the labels.
- Engine baseline: 2026-11-01, after job 040, plus the eminzo CLI.
- eminzo-ai-factory is the Eminzo AI software factory product: the portable engine, its
  dashboard, the Claude Code and Codex adapters, the `eminzo` CLI that installs them for any
  team's repository, and Ask Eminzo (the product stage and its read-only MCP server). It builds
  itself with its own committed engine. The Eminzo desktop app lives in another repository and
  only publishes its binaries to this repository's Releases page.

## Product and functional context

- **Users/value:** development teams turn labelled GitHub issues of their own repositories
  into reviewed, gated pull requests, with a uniform flow every developer runs the same way.
  Builders implement; intake/spec/review/approval roles constrain their work. Product Leads and
  Owners use Ask Eminzo before any issue exists. The factory needs no hosted backend; optionally, `eminzo sync`
  sends the jobs' `job.snapshot` events to a paired workspace of the Eminzo web (the engine keeps no user database).
  The engine sends on `eminzo sync` (the full send, backfill included), after every `saveJob()` (`sync-on-save.js`: one
  bounded best-effort attempt per command, `EMINZO_SYNC_ON_SAVE=off` turns it off) and when the desktop's timer runs `eminzo sync`.
  Each job goes to one workspace only: the active one (`eminzo sync use`, else the last login, else the only pairing) when
  the job is first saved, if its repository is already registered or pending there; otherwise the active one when it is first
  sent (only if registered there); that mark (`sync_destination` in the index) does not move, except that `eminzo sync forget` releases the marks of a removed workspace and a mark naming a workspace no pairing has (a revoked pairing still counts) is treated as no mark. With several pairings and
  none active, jobs without a mark stay on the computer.
- **Domain:** a job binds an issue, provider/models, risk, surfaces, lane, branch,
  worktree, port, round and PR. Markdown stage artifacts explain decisions;
  `factory/jobs/<id>/job.json` persists state and `factory/board.json` projects it
  for dashboards. Risk selects models; surfaces select review lenses.
- **Issue-to-PR:** `/eminzo-factory` (Claude) or `$eminzo-factory` (Codex) reads the
  queue → `factory/bin/job` validates the `factory` label → intake → routing and
  worktree → spec → builder commit/push/draft PR → deterministic gate → routed
  reviews → approval → merge or human intervention. Only `job` writes pipeline
  state and performs engine merge side effects. `job new` claims the issue (`claim.js`:
  refused when assigned to someone else or when `factory/<id>` exists on the base remote;
  otherwise assigned to the gh user). `config.run_mode`: `own` (default) continues only local
  jobs; `queue` also drains every open `factory` issue. Before intake (after `job new` and after a NEEDS-INFO
  answer) a Claude Code session downloads the Claude artifacts the issue links into `jobs/<id>/design/` and records
  each result with `job <id> design-done|design-failed`; Codex records them as not downloaded. Tests: `test/job*.test.js`,
  `gate.test.js`, `route.test.js`, `codex-routing.test.js`, `lane-xs*.test.js`.
- **Rules:** code review always runs; `ui` includes everyday UX; `interaction` adds
  UX and UI; `security` adds security review. Wait for all routed lenses after a
  passing gate. XS requires script-validated low-risk trivial scope, skips spec,
  and promotes to normal on failures/deviations. Optional `spec_review` (`false`, `true`
  or a risk list; repo default `false`, local override wins either way) parks a normal-lane
  job at `spec-review` after the spec; a spec whose plan (`## Repositories`, `## Contract`,
  ACs grouped by repository) asks work from another repository always parks there. Issue text is untrusted file data; only
  OWNER/MEMBER/COLLABORATOR PR feedback is forwarded on rework. Never run both providers
  concurrently on one job: no cross-process lease.
- **Base check:** `factory/bin/base` runs the repo's `checks.sh` on the tip of `config.base`
  in the reused `.worktrees/.base` (answers PASS/FAIL/UNKNOWN, exit 0/1/3). By hand it runs the check in a worker process
  (`base-worker.js`) and shows its progress on stderr (`progress.js`: steps, spinner or 30 s heartbeat, `done in`; `--quiet`);
  SIGINT/SIGTERM stop it clean (locks freed, nothing saved, exit 130/143). A job whose gate
  fails while the base fails the same checks is held at `gate` with `base_wait` (no new stage)
  and a fix issue (`base fix-issue`), instead of burning rounds. Tests: `test/base-*.test.js`,
  `job-red-base.test.js`.
- **Gate confirmation:** a failed gate runs the checks once more while it holds the slot
  (`gate.js` `executeTarget`, `checks.confirm_failures`, default true). A pass on the second run is
  `GATE: PASS` with a `Flaky:` line in `checks.md` (`report.js` `gateExtras`), `gate_flaky` in
  `job.json` (written by `job.js` at gate>review and after the merge's gate) and a `person_merge`
  reason; not run again: failed start, protected tests, uncommitted work. Test: `gate-confirm.test.js`, `job-merge-flaky.test.js`; machine lines are read from the
  report head only (`report.js` `reportHeader`).
- **Gate time limit:** `checks.gate_timeout_minutes` (opt-in, no default) is passed as `timeoutMs` to
  `runChecks` by `gate.js`; a timeout is `GATE: FAIL` with `Checks timed out: yes (<n> minutes)`, never
  confirmed, and `job.js` `assertGateNotTimedOut` makes `to build` and `base` refuse it (the job goes to
  `needs-human`). It stops only the direct `sh` (children can outlive it and recreate files in a removed
  `own_tmpdir`); limit x 2 runs x repositories must stay under the slot's 4 hours (`DEFAULT_MAX_AGE_MS`).
  Test: `gate-timeout.test.js`.
- **Own temp folder:** `checks.own_tmpdir` (opt-in) makes `runChecks` create a short folder as `TMPDIR`/`TMP`/`TEMP`
  and remove it after the run. Test: `checks-own-tmpdir.test.js`.
- **Machine load line:** the gate writes `Machine load: <n> per core` and, above 2 per core, a busy-machine
  sentence (`report.js` `loadPerCore`, `busySentence`); never part of the verdict. Test: `gate-load.test.js`.
- **Gate measurement:** reports carry `Checks duration: <ms> ms` (and `Checks first run duration: <ms> ms` after a
  second run) in their head (`report.js` `durationLine`, `gateExtras`); `job.json` `gate_runs` (last 30, written by
  `job.js` `recordGateExit` on every way out of the gate stage, `recordGateRun` for the merge gate; entry shape in `gate-runs.js` `gateRunFrom`) and `tests` (`selfcheck.js` `jobTestCounts`, once per round at `build>gate`)
  go up in the `job.snapshot` event of `eminzo sync` (`job-snapshot.js` rebuilds them against the pinned contract and drops what does not fit; counts, durations, booleans and a timestamp: no titles, paths or names beyond the repository names the event already carries; `tests.repos` goes as `repos[].tests`, matched by `entry.name ?? 'main'`, the key `jobTestCounts` writes); `round-context.js` `testsAndGateSection` shows them and the median gate
  of the last jobs (`gate-runs.js` `medianGateSpan`); `learning.md` has a `## Tests` section; `job metrics` prints the median gate, the flaky and timed-out runs and the median tests added over finished local jobs (`gate-runs.js` `gateStats`, jobs without the fields skipped). The learnings pull request (`learnings.js` `suggest`) appends two suggestions after all the others (they are the first cut at the 10-suggestion cap), read from the records' `## Tests` lines (`learning.js` `testsItems` writes `Gate on normal load: <span> (<n> ms)`; `parseRecord` reads the milliseconds back, which win over the text): gate slower (`gate-runs.js` `gateGrowth`: the median gate of the newest 8 jobs against the 8 before, ordered by finish time with `byFinish`, at 1.5 times or more, 5 jobs minimum before; constants chosen, not measured) and a flaky gate (`flakyJobs`: 2 jobs among the newest 16). Jobs are named by `jobRef` (the issue number, else the id's number; bare, never `#<n>`, because `prBody` strips references) and the texts stay under 200 characters, the cut of `prBody`, so it shows them unchanged. `state/diagnosis.js` reuses `gateSample`, `gateGrowth` and `flakyJobs` for its `suite-growth` and `flaky-gate` proposals; a flaky pass is not an extra round, so it is not in the causes. Informational only.
  Tests: `gate-load.test.js`, `metrics.test.js`, `gate-confirm.test.js`, `round-context.test.js`, `learning.test.js`, `learnings-plan.test.js`, `selfcheck.test.js`.
- **Checks slot:** the full checks (the gate's and the base check's `checks.sh`) run one at a
  time per machine, across every repository: `factory/lib/checks-lock.js` takes
  `~/.eminzo/checks.lock` (`EMINZO_CHECKS_LOCK`, `off` disables it; also off under the Node test
  runner). The gate waits for it up to `checks.slot_wait_minutes` (5, or `EMINZO_CHECKS_WAIT_MS`)
  and, if it stays busy, runs nothing, leaves the job at `gate` and exits 4 (`GATE: WAITING ...`),
  which the skill retries on the next pass. The nudge never takes it and agents are not capped.
  Lock order: the repository's base lock first, then the slot; the gate takes only the slot.
  `job checks-lock` shows the holder. Tests: `checks-lock*.test.js`, `gate-checks-slot.test.js`,
  `base-checks-slot.test.js`.
- **Ask Eminzo (product stage):** before any issue exists, a Product Lead/Owner takes an idea
  to an approved brief and a list of deliverables in functional language, with the repo as
  context (`/eminzo-product <idea>|status|estimate|map|report`, `$eminzo-product` in Codex;
  the desktop is the other front end). Steps: explore (method from `config.discovery`:
  `eminzo` default or `elephant-goldfish`), define, context-free review ("goldfish" readers),
  approve, deliverables with size/risk and estimates from the team's finished jobs. A brief is
  approved by a marker bound to a SHA-256 of its text (`brief_status` is the gate: only
  `approved` allows `can_create_issues`; any later edit makes it `changed`). Hand-off builds
  issue texts only: brief issue label `eminzo-brief`, deliverables `eminzo-deliverable`; the
  `factory` label is never set by Ask Eminzo, a tech lead adds it to accepted deliverables.
  `initiative` and the client report follow an initiative from GitHub, read-only.
  `factory/product-map.md` (optional, reviewed, `confirmed`/`assumed` statements) is the
  source for how the product works today. Nothing in this stage writes code, creates issues or
  labels. Tests: `brief*.test.js`, `handoff.test.js`, `product-map.test.js`, `discovery.test.js`,
  `initiative.test.js`, `client-report.test.js`, `factory-estimate.test.js`, `labels.test.js`.
- **`eminzo mcp` / `factory/bin/mcp`:** stdio JSON-RPC (MCP) server, strictly read-only; the only
  GitHub calls are `gh` reads. Tools: jobs/queue/waits/diagnosis/`delivery_metrics`/estimate (factory state), brief
  tools (`check_brief`, `brief_status`, `approve_brief`, `handoff_drafts`, review prompts),
  `product_map`, `setup_status`, `initiative`, `initiative_report`, `discovery_methods`. `eminzo install`
  registers it in Claude Code and Codex. Tests: `mcp-*.test.js`, `cli-mcp-register.test.js`.
- **Distribution:** two ways to put the factory in a repository. (1) Committed engine: the
  repository carries `factory/lib`, `factory/bin` and the adapters (this repo; the Eminzo
  desktop kit install). (2) The `eminzo` CLI (npm `@eminzo/factory`): `eminzo install` puts the
  adapters (factory and product skills, agents) in the home folder and registers the MCP server,
  `eminzo enable` opens a pull request with only the repository's files (`factory/config.json`
  pinned to an engine range, `checks.sh`, `project.md`), and the engine runs from the package
  with `EMINZO_ENGINE` set. Tests: `test/cli-*.test.js`, `test/engine-location.test.js`.
- **Notifications:** optional best-effort lifecycle events (`config.notifications`); the Discord
  webhook comes only from the environment (`FACTORY_DISCORD_WEBHOOK_URL`), output is redacted
  and failures never affect a job (`docs/notifications.md`).
- **Unknown/unverified:** live GitHub access, provider model availability and real Claude
  Code/Codex sessions using the user-level adapters (hooks of agents in `~/.claude/agents`)
  are not established by tests. Missing/ambiguous Codex usage is unavailable cost, never
  proof of zero cost (`test/codex-cost*.test.js`). The desktop app's code is not in this repo.

## Stack

- Node.js >=22.13.0 (root and `cli/package.json` `engines`), JavaScript ESM (`factory/package.json`
  is `type: module`), built-in HTTP/fs/test APIs; no runtime dependencies (engine and CLI).
  Exact dev pin: `puppeteer-core` 24.43.1 for visual checks (requires a compatible local Chrome).
- POSIX `sh` entrypoints in `factory/bin/` and `factory/checks.sh`; `gh` and `git` are required
  at run time.
- CI: only `.github/workflows/keep-desktop-latest.yml` (release safety net); tests are not run
  in CI, the gate runs `checks.sh` locally.

## Commands

- Tests: `npm test` → `node --test test/*.test.js`; `sh factory/checks.sh` enforces that exact
  script, then runs it. No build, lint or typecheck step for the engine. Tests make their temp folders with `tempDir(prefix)` from `test/helpers/tmp.js` (removed when the test file exits); `test/temp-dir-guard.test.js` fails on a direct `mkdtempSync`.
- CLI: `node cli/build.mjs` builds `cli/dist/`; `cd cli && npm pack` makes the package;
  `node cli/bin/eminzo.js help` lists the commands (`install`, `uninstall`, `doctor`, `enable`,
  engine commands, `mcp`, `show`).
- Adapters: `npm run sync-agents` rewrites `.claude/agents/` and `.codex/agents/` from
  `factory/roles/`; `node cli/scripts/sync-agents.mjs --check` fails when they drift.
- Dashboard: `factory/bin/dashboard [port]` (loopback, default 8000), open
  `http://localhost:8000/dashboard.html` or `dashboard.html?demo`.
- Engine graph: `factory/bin/job graph > factory/pipeline.json`; regenerate when
  transitions change (`test/pipeline-graph.test.js` detects drift).
- Labels: `factory/bin/setup` creates every label in `factory/lib/labels.js` (`LABELS`); `factory:pr` (`ENGINE_LABELS`) is put by the engine on each PR of a job and created on first use, or by `factory/bin/setup factory:pr`. `factory/bin/job label-prs` (`eminzo job label-prs`) labels the existing `factory/<job id>` PRs of this repository once.
- Release (human steps, see Conventions): `npm run release:cli` creates the CLI GitHub Release.

## Testing

`node:test` with `node:assert/strict`; no mocking library. Pick the cheapest level that proves the criterion.

- **Pure level (default).** A test that imports a `factory/lib` function and calls it, or reads a file under `factory/`
  (roles, templates, docs, skills) and asserts on its text. It touches no process, no git and no network, and runs in
  milliseconds. Asserting on the text of a role, template or skill is allowed here only for a contract that the engine or the agents parse or depend on (a heading, a token, a tag), never for prose: a test of prose is a change-detector test. Most criteria belong here: a decision, a parser, a validator, a role or template rule. When logic is
  tangled with I/O, extract the decision into a function and test that.
- **Harness level.** Tests that build real git repositories and run the engine (`factory/bin/job`, `gate`, ...) as a
  subprocess, through `test/helpers/job-harness.js` (`setup()`, `toGate`, `gateToApprove`), `repos-job.js` and `repos-merge.js`
  (several repositories, one worktree each) and the other `*-harness.js` / `*-fixture.js` helpers. Use one only when the
  criterion is about the engine and its repositories working together (a stage transition, a merge, a worktree).
- **Cost of the harnesses (measured).** `setup()` of `repos-job.js`: about 1.6 s and 24 git processes. One engine
  `job <id> to build` with two related repositories: 1.5 to 2.3 s and about 35 git processes. `atApprove()` of
  `repos-merge.js`: about 14.5 s and 156 git processes per test. Reuse one `setup()` for several assertions of the same
  state instead of one per test, and never use a harness to check a pure decision.
- **Fakes.** `fake-gh-*.js`, `fake-agent-clis.js` and `fake-web.js` stand in for `gh`, the agent CLIs and the web; never
  call the real ones.
- **One test file:** `node --test test/<file>.test.js`. Never run the whole suite while building (the gate does).
- **Cleanup.** Make every temp folder with `tempDir(prefix)` from `test/helpers/tmp.js`: it is removed when the test file
  exits, also after a failure. `test/temp-dir-guard.test.js` fails on a direct `mkdtempSync`. A test that starts a
  process or opens a port stops it itself.
- **Protected tests** (`protected_tests` in `factory/config.json`) are never edited by a job.

## Module map

Repository:

- `package.json`, `package-lock.json`: test command, `release:cli`/`sync-agents` scripts, dev pins.
- `test/`: engine, dashboard, CLI, MCP and installer-module tests and fixture helpers (`test/helpers/`).
- `README.md`, `CONTRIBUTING.md`, `docs/`, `research/`: usage, product stage, MCP, notifications,
  releasing runbook, CLI requirement and packaging decisions, costs and efficiency notes, design
  history (`docs/history/`); source/tests take precedence over stale descriptions.
- `LICENSE`, `cli/LICENSE`: MIT license texts.
- `scripts/`: `release-cli.mjs` (CLI GitHub Release, always `--latest=false`) and
  `keep-desktop-latest.mjs` (run by the workflow to keep the desktop release Latest).
- `.github/`: README images and the `keep-desktop-latest` workflow.
- `examples/landing/`: a small example app (gamified landing page) the factory built in its first
  home; a target for trying the factory, not part of the engine. Test: `test/example-landing.test.js`.

Portable factory engine:

- `factory/config.json`, `factory/checks.sh`, `factory/package.json`, `factory/project.md`:
  repo-specific routing, checks, ESM boundary and agent context.
- `factory/config.local.json` (gitignored, optional): per-developer override of `concurrency`,
  `default_provider`, `language`, `max_rounds` (lower only), `auto_merge` (false only), `run_mode` (`own` only),
  `spec_review` (either way; `specReviewFor()` in `util.js` resolves it) and `discovery`; also `related_checkouts`
  and `sync` (`{ "url" }`, the web `eminzo sync login` pairs with) (local only, not overrides; `LOCAL_ONLY` in `util.js`).
- `factory/bin/`: shell entrypoints for job, gate, route, nudge, selfcheck, protect-tests, guard-tests, approve, visual,
  base, profile, mcp, related, sync, status, setup, init, ensure-output and dashboard; implementation lives in `factory/lib/`.
- `factory/lib/`: `job.js` state/transitions/GitHub; `route.js`/`intake.js` classification;
  `gate.js`/`nudge.js`/`check-stamp.js` checks and fingerprinted reuse; `report.js` readable gate
  reports; `selfcheck.js` the builder's pre-READY check (it also fails on AI attribution lines in the branch's commits, via `commit-attribution.js`: `Co-Authored-By:` and `Claude-Session:`); `guard-tests.js` the builder's Bash hook that refuses the full suite; `protect-tests.js` the builder's PreToolUse
  hook; `approve.js` deterministic approval; `diff.js` scope/XS limits; `overlap.js` shared
  file scheduling; `round-context.js` review handoffs (and its `## Tests and gate` section); `gate-runs.js` the `gate_runs` entry of a gate attempt and the median gate of the last jobs; `cost.js` provider accounting;
  `visual*.js` browser checks; `project-map.js` context freshness; `run-mode.js`
  `config.run_mode`; `claim.js` the `job new` issue claim; `designs.js` the designs an issue links (link
  detection, `design/index.json`, the `## Designs` section of issue.md and the `design-*` commands; only `job.js`
  imports it, and `handoff.js` only for `designLinks`; tests `designs*.test.js`, `job-designs.test.js`); `util.js` config, paths and
  `EMINZO_ENGINE` (`installedEngine()`/`engineDir()`/`engineCommand()`); `stacks.js` per-stack
  detection, commands, `ac_pattern`, `checks.sh` (templates in `factory/templates/checks/`,
  affected-only for Nx and Turborepo) and the prepare command of each lockfile; `base.js` the base
  check (`base-worker.js` its by-hand worker, `progress.js` its stderr renderer) and `red-base.js` its held-job wording/facts; `lessons.js`, `metrics.js`, `profile.js`,
  `record-facts.js` (the PR record's facts line), `section.js`, `ensure-output.js`, `init.js`;
  `related-repos.js` pure validation of the team `related_repos` and the local `related_checkouts`, the valid entries, `remoteSlug`, names and `knownRepoNames` (used by `util.js`, `related.js` and `eminzo doctor`); `related.js` (`factory/bin/related`, `eminzo related`) the read-only state of each related checkout (`ok`/`mismatch`/`missing`, and whether an `ok` one has a factory; each git call is bounded, 3 s for the desktop views and 60 s for the engine (`EMINZO_ENGINE_GIT_TIMEOUT_MS`), and a git that does not answer is `missing`/a refusal, never `mismatch`/"no remote"); `protect-tests.js` also refuses builder file edits inside a related checkout; `protect-tests.js` rule 5 also refuses any edit inside a context worktree (`<main>/.worktrees/context/<name>/<id>`); `context.js` the read-only context of related repositories: detached worktrees at the freshly fetched base commit (`fetchBase`, `ensureContextWorktree`, `removeContextWorktree`, `sweepContextWorktrees`; `job.json` `context`, local data that is never synced); `setup-status.js` pure setup marker and related coverage line (used by `eminzo doctor` and the `setup_status` and `product_map` tools);
  `sync.js` (`factory/bin/sync`, `eminzo sync [login [--json] [--url <address>] | forget <address> [--json] | status | use [<workspace>] | share [--off] <owner/name>... | --dry-run [--job <ref>]]`) reads the local index (read-only, never `title`) and dispatches; `--dry-run` prints the validated `job.snapshot` events and uses no network (`sync.js` itself has no network code: it loads the modules below with `import()` only for login, status, share and send); `sync-forget.js` `eminzo sync forget`: removes the pairings of a web address, their credentials (`secret-store.js` `delete`) and their job marks (`releaseWorkspaces` in `index-db.js`), no network; `sync-login.js` takes `--url <address>` and then reads no `sync.url`; `sync-use.js` `eminzo sync use`: sets or prints the active workspace in `sync.json`, JSON on stdout, no network and no secure store (loaded before the store); `sync-share.js` `eminzo sync share`: one `POST /v1/sync/repository-requests` per repository (body only `repository`: `related_repos` is local only and is never sent, the web groups repositories itself), the local switch, JSON on stdout (`related` stays in each result, always null); `sync-local.js` `sync.url` (`config.local.json` `sync`, else `~/.eminzo/config.json`) and the pairings in `~/.eminzo/sync.json` (0600, no secret), with the optional `active` (`activePairing`, `needsUse`, `setActive`; a login sets it); `secret-store.js` the credential in the system's secure store (`security`, `secret-tool`, PowerShell; the secret only on stdin, no fallback file); `sync-http.js` the fetch client (Bearer only, no redirects, timeout, backoff with jitter, `Retry-After`); `sync-login.js` the device flow; `sync-send.js` sending (each job only to its workspace, `eligibleOf`: marked with it, or unmarked when it is the active one, the mark written before the POST with `claimBatch`; registered repositories only, never one pending, declined or switched off, coalesced, batches of 100 events/1 MiB, 401 revokes, backfill pages) and `status` (`active`, `needs_use`, per workspace `active` and `marked`); `sync-on-save.js` the sync of every job save (`saveJob()` calls `markOnSave` on every save (it marks the job with the active workspace only when its repository is registered or pending there and not switched off here; otherwise the job takes its mark in `claimBatch`) and schedules the attempt once per process with `setImmediate`): `syncOnSaveEnabled` (off with `EMINZO_SYNC_ON_SAVE=off`, the index off, no `~/.eminzo/sync.json`, or the Node test runner without `EMINZO_SYNC_ON_SAVE=on`) and `syncOnSave`, one attempt of at most 3 s (store included), no retries, one batch per workspace newest first, silent but for one `sync:` stderr line on a failure; it loads `sync-send.js`, `sync-http.js` and `secret-store.js` with `import()`; tests `sync-on-save.test.js`, `job-sync-on-save.test.js`; `index-db.js` keeps what each workspace confirmed in `sync_confirmed`, each repository's switch, web state (`registered`/`pending`/`declined`/`none`) in `sync_repository` (its old `related` column is no longer written or read), and each job's one destination in `sync_destination` (`destinationsFor`, `claimDestination`: written once; `releaseWorkspaces` deletes the marks of a forgotten workspace and `claimDestination` with `known` replaces an orphan mark) (all created on use, outside `TABLES`, `SCHEMA_VERSION` unchanged); tests `sync-*.test.js` (`sync-share.test.js` the request, `sync-retention.test.js` waiting, declined, switch and status, `sync-active.test.js` the active workspace and the marks), `secret-store.test.js` with the simulated web `test/helpers/fake-web.js`; `job-snapshot.js` builds one event from a job with an allowlist (the fields the contract lists, copied one by one; `gate_runs`, `tests` and `repos[].tests` are rebuilt entry by entry and checked against the contract's own limits, a bad one is left out and the rest still goes) and validates it; `json-schema.js` the dependency-free JSON Schema validator (fails on a keyword it does not know); `contracts/` the pinned copy of the `job.snapshot` v1 schema from `bqsistemas/eminzo-ai-dashboard` and `job-snapshot-v1.source.json` (its repository, commit and sha256 per file, with the fixtures in `test/fixtures/job-snapshot/`); changing the copy is an on-purpose edit of that file. A CLI release that holds `gate_runs` and `tests` goes out only after the dashboard that accepts them (`a3bbe4a` or later) is deployed (`docs/releasing.md`). `job.merged_at` is written when a job ends `merged`: GitHub's time when a person merged (none when GitHub gives none), `finished` when the factory merged, the latest of `repos[].merged_at` in a job of several repositories.
  `dashboard.js` the static dashboard server. Engine modules remain dependency-free.
- `factory/lib/status.js` (`factory/bin/status`, `eminzo status`): read-only terminal view of the jobs of every repository in the local index (`readIndex`), with `--watch`, `--json`, `--repo`, `--all`, `--stale`; reads only `base` of each `<local_path>/factory/config.json`; reuses `publicJob` of `product-view.js` (exported); test `status.test.js`.
- `factory/lib/labels.js`: the single list of GitHub labels (factory and Ask Eminzo, plus `ENGINE_LABELS`: `factory:pr`); edit only it.
- `factory/lib/pr-label.js`: pure logic of the `factory:pr` label (`isJobBranch`, `prsToLabel`, `addPrLabel`: add, create on failure, retry once); `job.js` `labelJobPrs` calls it at build>gate, gate>review and approve>merging (mark `pr_labeled` in `job.json`, local only) and `job label-prs` for existing PRs; tests `job-pr-label.test.js`, `job-label-prs.test.js`.
- `factory/lib/notifications.js`, `factory/lib/connectors/`: optional best-effort lifecycle
  dispatcher and secret-safe Discord webhook adapter.
- `factory/lib/brief.js`, `brief-approval.js`, `brief-review.js`, `handoff.js`, `product-map.js` (source prefix by repository, `Repositories` line),
  `discovery.js`, `client-report.js`: Ask Eminzo's pure product-stage logic (brief contract, hash
  approval and gate, goldfish reader prompts, issue-draft hand-off, functional map, discovery
  method detection, weekly client report); none talks to GitHub.
- `factory/lib/mcp.js`, `factory/lib/mcp/`: the read-only MCP server (stdio protocol, JSON schema
  validation, tool definitions). `factory/lib/state/`: read-only state queries behind its tools
  (jobs, queries, github, history, estimate, diagnosis, delivery, initiative, stats); `delivery.js` computes the
  schema 1 delivery metrics for `job metrics delivery` and the `delivery_metrics` tool (test: `delivery-metrics*.test.js`; `job.js` loads it
  with `import()` only for that command, never statically); `job.js` stays the
  only writer of job state.
- `factory/pipeline.json`: generated stage/transition graph consumed by dashboards and the desktop.
- `factory/roles/`: eight provider-neutral worker contracts; `factory/templates/`:
  project/config/review structure, agent templates (`agents.json`) and per-stack checks.
- `.claude/agents/`, `.codex/agents/`: provider wrappers/profiles for the shared roles (generated
  by `sync-agents`; edit the roles and templates, not these).
- `.claude/skills/eminzo-factory/`, `.agents/skills/eminzo-factory/`: canonical
  orchestrators. Provider-parity tests protect the shared contract.
- `.claude/skills/eminzo-product/`: the Ask Eminzo skill (single source; the CLI build derives the
  Codex copy).
- `factory/jobs/`, `factory/board.json`, `.worktrees/`: ignored local runtime state.

eminzo CLI (npm package `@eminzo/factory` 0.2.3; this repo runs its own committed engine, never the CLI):

- `cli/package.json`, `cli/README.md`: package, `eminzo` bin, files allowlist (published, public access;
  `prepublishOnly` runs the full tests).
- `cli/build.mjs`: builds the gitignored `cli/dist/`: `factory/` (the engine, without this repo's
  data or config), `adapters/` (skills and agents rewritten by `cli/src/adapters.js` to call
  `eminzo <command>`, roles embedded; both skills for Claude Code and Codex) and `build.json`.
- `cli/bin/eminzo.js`, `cli/src/`: `main.js` commands; `engine.js` runs an engine script with
  `EMINZO_ENGINE` set and the repo's `engine` range enforced (a repo that commits its engine runs
  its own; `sync` and `status` also run outside an enabled repo, with the packaged engine and no repo checks; `status` runs the committed engine only when it has `bin/status`);
  `install.js`, `doctor.js`, `enable.js` (pull request with the repo footprint; `--base origin/<branch>` for a base that is not the default branch), `pin.js` (follows `base` of the checkout's config), `base-ref.js` (validates a `<remote>/<branch>` base),
  `mcp-register.js` (adds/removes only the `eminzo` MCP entry through each tool's own command),
  `semver.js`, `paths.js`.
- `cli/scripts/`: `sync-agents.mjs` renders the committed agent adapters from the roles.
- `cli/src/installer/`: pure install modules shared with the Eminzo desktop installer: `preflight.js`,
  `remote.js`, `checks.js` (stack detection, via `factory/lib/stacks.js`), `plan.js` (`.gitignore` lines), `kit.js` (the engine
  file list).

Dashboard (plain browser ESM, no build):

- `factory/dashboard.html`, `factory/dashboard.css`, `factory/dashboard.js`: shell,
  theme/i18n data, polling board and drawer rendering.
- `factory/artifact-cache.js`: the dashboard's cache of job files; only files that exist are kept,
  hits are dropped on every board change.
- `factory/product-scope.js`: the dashboard's board, one grid for both scopes (pure helpers: the rows of "This repo" and of
  "Product", the row heads, the lanes with their station and cells, the scoped job list) over `/product.json`, served by
  `lib/dashboard.js` from `lib/product-view.js` and the local index.
- `factory/stations.js`: the station at the head of each lane (agent, machine or person), the list it opens and the behaviour
  of that list (open, Escape, outside click, hover focus).
- `factory/job-card.js`: the card of a job (corner avatar, title, repository list of a multi-repository job, read-only tag).
- `factory/metrics-table.js`: rows and DOM-free table renderer for `board.metrics` (`job metrics`).
- `factory/quality-popover.js`: opens and closes the Calidad popover of the header (button, Escape, outside click, focus).
- `factory/header-stats.js`: the header counters (jobs, running, agents, waiting), the cost text and the page name.
- `factory/job-files.js`: stage derivation and details of a job, the allowlisted job files, GitHub links and the lane chip.
- `factory/activity.js`, `factory/avatars.js`: agent/card projections and constant-built octopus SVGs.
- `factory/demo/`: fixture board and example stage artifacts (neutral example repository).

## UI contract

- **Tokens:** dashboard `factory/dashboard.css` (`--bg`, `--panel`, `--ink`, `--line`,
  `--pass`, `--changes`, `--alert`, `--stage-*`; light/navy). Reuse tokens.
- **Breakpoints/viewports:** dashboard max-width 1200/980/900/640px; configured visual
  matrix 390/768/1024/1440px × en/es/pt × light/dark. Preserve keyboard/focus behavior,
  overflow handling and reduced-motion fallbacks.
- **i18n:** dashboard `#i18n` JSON has en/es/pt, selected by `board.language` from
  config (this repo: `es`); es/pt can be longer, so wrap/truncate safely. All keys must exist
  in all three. Protocol tokens/headings/notes stay English.
- **Stable ids/routes:** dashboard `#top`, `#brand`, `#stat-jobs`, `#stat-running`, `#stat-agents`,
  `#stat-waiting`, `#scope-switch`, `#quality`, `#quality-pop`, `#metrics-table`, `#board`, `#drawer`,
  `#guide`, `#status`, `#theme-toggle`.
- **Security/CSP:** the dashboard stays local-only (loopback server, GET/HEAD, no traversal,
  no dotfiles, never a job's `design/` folder of downloaded HTML); no remote resources. Under the CLI the page comes from the engine and only
  `board.json` and `jobs/` from the repository.

## Conventions

- Conventional Commits only; no AI attribution or `Co-Authored-By` lines. Job branches
  are `factory/<id>` in `.worktrees/<id>`; derive checkout/base/PR targets from
  `config.base`, never a hardcoded branch. Keep changes inside the assigned scope.
- Keep tests and docs in the same commit as the change they cover. Strict TDD is enabled for
  implementation: write the failing test first. Use Node built-in tests, generally
  `<module>.test.js`; test servers listen on port 0.
- Never edit protected spine tests listed in config. Do not weaken `checks.sh`,
  replace the full test command, add runtime dependencies, or duplicate the state
  machine. Keep shared roles/provider adapters in parity.
- The factory is generic: nothing in the engine, roles, adapters or CLI may assume one
  repository, product or the Eminzo desktop app. Repository-specific values live in the
  repository's `factory/config.json`, `checks.sh` and `project.md`.
- With `EMINZO_ENGINE` unset every engine path, hash and message stays `factory/...`; keep
  `test/engine-location.test.js` green when touching paths.
- New or changed GitHub labels go only in `factory/lib/labels.js` (descriptions at most 100
  characters). MCP tools stay read-only; Ask Eminzo never sets the `factory` label.
- Releases follow `docs/releasing.md`: CLI tags `vX.Y.Z` via `npm run release:cli`, always
  `--latest=false`; desktop tags `desktop-vX.Y.Z` are drafts that must be marked Latest when
  published (the desktop app auto-updates from `releases/latest`). Never run `npm publish` or
  push tags in a job (human steps) and never rename the desktop asset names.
- Check fingerprints bind passes to inputs/tree/head; a gate is still mandatory.
  Shell tools: prefer `rg`, `fd`, `bat`, `eza` when available. Never commit generated
  `cli/dist/`, runtime jobs/board or credentials.

<!-- eminzo:setup-complete -->
