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
  Owners use Ask Eminzo before any issue exists. No hosted backend or user database exists.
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
  `## Wait`) asks work from another repository always parks there. Issue text is untrusted file data; only
  OWNER/MEMBER/COLLABORATOR PR feedback is forwarded on rework. Never run both providers
  concurrently on one job: no cross-process lease.
- **Cross-repo delegation and waits:** after `approve-spec`, `job <id> delegate` creates one issue
  (label `factory`, markers `factory:origin` and `factory:wait`) in each related repository the plan builds with its
  own factory, records `delegations` and posts the `factory:delegated` handshake on the origin issue;
  `job new` in that repository verifies the origin marker (author association, related repository, handshake by the
  same login) before it trusts it. A job that waits for another repository's pull request keeps its stage with
  `repo_wait`, uses no concurrency slot, is refused `to build` with `WAITING` and is checked by `job <id> wait`; a failed
  wait parks it in needs-human, where only `to spec` (a new plan) leaves. Calls to other repositories are bounded
  (`EMINZO_GH_TIMEOUT_MS`) and use `related_checkouts[].account` as `GH_TOKEN`. Tests: `test/job-delegate.test.js`,
  `job-repo-wait.test.js`, `job-origin.test.js`, `index-cross-repo.test.js`.
- **Hosted jobs:** `built by: hosted job` is a related repository with no factory; `delegate` also creates a job of this
  factory for it (`job.hosted`, `executed_by`, id `<issue>-hosted-<name>`) with its worktree in the related checkout
  (`.worktrees/hosted/<name>/<id>`), found by origin job and name on a rerun. `lib/hosted.js` owns the paths, `baseOf` (the
  related repository's base for a hosted job) and the generated checks. Issue-based lookups (`job new`, `findJob`, the index's
  origin test) skip hosted jobs. Tests: `test/job-hosted.test.js`.
- **Base check:** `factory/bin/base` runs the repo's `checks.sh` on the tip of `config.base`
  in the reused `.worktrees/.base` (answers PASS/FAIL/UNKNOWN, exit 0/1/3). A job whose gate
  fails while the base fails the same checks is held at `gate` with `base_wait` (no new stage)
  and a fix issue (`base fix-issue`), instead of burning rounds. Tests: `test/base-*.test.js`,
  `job-red-base.test.js`.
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
  at run time. Python + Pillow only to regenerate the office atlas.
- CI: only `.github/workflows/keep-desktop-latest.yml` (release safety net); tests are not run
  in CI, the gate runs `checks.sh` locally.

## Commands

- Tests: `npm test` → `node --test test/*.test.js`; `sh factory/checks.sh` enforces that exact
  script, then runs it. No build, lint or typecheck step for the engine.
- CLI: `node cli/build.mjs` builds `cli/dist/`; `cd cli && npm pack` makes the package;
  `node cli/bin/eminzo.js help` lists the commands (`install`, `uninstall`, `doctor`, `enable`,
  engine commands, `mcp`, `show`).
- Adapters: `npm run sync-agents` rewrites `.claude/agents/` and `.codex/agents/` from
  `factory/roles/`; `node cli/scripts/sync-agents.mjs --check` fails when they drift.
- Dashboard: `factory/bin/dashboard [port]` (loopback, default 8000), open
  `http://localhost:8000/dashboard.html` or `dashboard.html?demo`.
- Engine graph: `factory/bin/job graph > factory/pipeline.json`; regenerate when
  transitions change (`test/pipeline-graph.test.js` detects drift).
- Labels: `factory/bin/setup` creates every label in `factory/lib/labels.js`.
- Atlas: `python3 factory/assets/pixel-office-2/build_atlas.py` (requires Pillow).
- Release (human steps, see Conventions): `npm run release:cli` creates the CLI GitHub Release.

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
  (local only, not an override; `LOCAL_ONLY` in `util.js`).
- `factory/bin/`: shell entrypoints for job, gate, route, nudge, selfcheck, protect-tests, guard-tests, approve, visual,
  base, profile, mcp, related, setup, setup-spec-review, init, ensure-output and dashboard; implementation lives in `factory/lib/`.
- `factory/lib/`: `job.js` state/transitions/GitHub; `route.js`/`intake.js` classification;
  `gate.js`/`nudge.js`/`check-stamp.js` checks and fingerprinted reuse; `report.js` readable gate
  reports; `selfcheck.js` the builder's pre-READY check; `guard-tests.js` the builder's Bash hook that refuses the full suite; `protect-tests.js` the builder's PreToolUse
  hook; `approve.js` deterministic approval; `diff.js` scope/XS limits; `overlap.js` shared
  file scheduling; `round-context.js` review handoffs; `cost.js` provider accounting;
  `visual*.js` browser checks; `project-map.js` context freshness; `run-mode.js`
  `config.run_mode`; `claim.js` the `job new` issue claim; `designs.js` the designs an issue links (link
  detection, `design/index.json`, the `## Designs` section of issue.md and the `design-*` commands; only `job.js`
  imports it, and `handoff.js` only for `designLinks`; tests `designs*.test.js`, `job-designs.test.js`); `util.js` config, paths and
  `EMINZO_ENGINE` (`installedEngine()`/`engineDir()`/`engineCommand()`); `stacks.js` per-stack
  detection, commands, `ac_pattern`, `checks.sh` (templates in `factory/templates/checks/`,
  affected-only for Nx and Turborepo) and the prepare command of each lockfile; `base.js` the base
  check and `red-base.js` its held-job wording/facts; `lessons.js`, `metrics.js`, `profile.js`,
  `record-facts.js` (the PR record's facts line), `section.js`, `ensure-output.js`, `init.js`;
  `related-repos.js` pure validation of the team `related_repos` and the local `related_checkouts`, the valid entries, `remoteSlug`, names and `knownRepoNames` (used by `util.js`, `related.js` and `eminzo doctor`); `related.js` (`factory/bin/related`, `eminzo related`) the read-only state of each related checkout (`ok`/`mismatch`/`missing`, and whether an `ok` one has a factory); `protect-tests.js` also refuses builder file edits inside a related checkout; `setup-status.js` pure setup marker and related coverage line (used by `eminzo doctor` and the `setup_status` and `product_map` tools);
  `dashboard.js` the static dashboard server. Engine modules remain dependency-free.
- `factory/lib/labels.js`: the single list of GitHub labels (factory and Ask Eminzo); edit only it.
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
  its own); `install.js`, `doctor.js`, `enable.js` (pull request with the repo footprint),
  `mcp-register.js` (adds/removes only the `eminzo` MCP entry through each tool's own command),
  `semver.js`, `paths.js`.
- `cli/scripts/`: `sync-agents.mjs` renders the committed agent adapters from the roles.
- `cli/src/installer/`: pure install modules shared with the Eminzo desktop installer: `preflight.js`,
  `remote.js`, `checks.js` (stack detection, via `factory/lib/stacks.js`), `plan.js` (`.gitignore` lines), `kit.js` (the engine
  file list).

Dashboard and office (plain browser ESM, no build):

- `factory/dashboard.html`, `factory/dashboard.css`, `factory/dashboard.js`: shell,
  theme/i18n data, polling board and drawer rendering.
- `factory/artifact-cache.js`: the dashboard's cache of job files; only files that exist are kept,
  hits are dropped on every board change.
- `factory/product-scope.js`: the dashboard's Product scope (pure helpers: rows per repository, scoped job list, board
  markup) over `/product.json`, served by `lib/dashboard.js` from `lib/product-view.js` and the local index.
  The board is one grid (a column of row heads, every lane spanning all rows); `/tasks.json` adds the task label, the "unblocks N
  parts" mark, the slots of a row and the group-by-task rows. `demo/product.json` is board A, `demo/product-waiting.json` board A2
  (`?demo&scenario=waiting`).
- `factory/cross-pipeline.js`: the "Pipeline for cross-repo task" panel of the Product scope (one row of seven stages per repository).
- `factory/job-drawer.js`: pure helpers of the job drawer for the three kinds of job (own, hosted part, read-only job of a related
  repository): the strips under the header (`data-open-repo` link), the summary and the tabs.
- `factory/lib/related-files.js`: serves `GET /related/<owner>/<name>/jobs/<id>/<file>`, the `.md` files of a related repository's own
  factory read from its checkout (read only, contained, every refusal a plain 404).
- `factory/cross-repo-view.js`: the dashboard's Cross-repo tasks view (pure helpers: inbox, one track per task, when the view
  toggle applies) over `/tasks.json`, served by `lib/dashboard.js` from `lib/state/cross-repo.js` and the local index.
  `demo/tasks.json` is the fixture `?demo` reads.
- `factory/metrics-table.js`: rows and DOM-free table renderer for `board.metrics` (`job metrics`).
- `factory/pipeline-canvas.js`, `factory/activity.js`, `factory/avatars.js`: stage
  inspector/job links, agent/card projections and constant-built octopus SVGs.
- `factory/office*.js`: pure board-to-room projection, 768x500 geometry, canvas,
  navigation, wandering/work/bubble state machines; clock/rng injected for tests.
- `factory/sprite-atlas.js`, `factory/assets/`, `factory/OFFICE.md`: generated sprite
  coordinates, source art/Python generator and design notes; edit generator, not atlas.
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
- **Stable ids/routes:** dashboard `#board`, `#office`, `#office-canvas`, `#pipeline`,
  `#pipeline-job`, `#pipeline-inspector`, `#drawer`, `#guide`, `#status`, `#theme-toggle`.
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
