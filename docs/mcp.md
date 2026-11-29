# `eminzo mcp`: the factory's state for agents

`eminzo mcp` answers questions about the factory of the current repository ("what is waiting for me",
"why is job 177 in round 3", "how much did this week cost") as a
[Model Context Protocol](https://modelcontextprotocol.io) server. Ask Eminzo, the chat in the Eminzo
desktop app, uses it. Any Claude Code or Codex session can use it too.

It is **read-only**. It runs no git command and changes no file. The GitHub calls it makes are reads
through `gh` (`issue list`, `issue view`, `pr list`, `pr view`); it never creates, edits, labels or closes anything.

## How it runs

There is no server to deploy and no port to open. The agent starts `eminzo mcp` as a child process with
the session, talks to it over stdin/stdout (newline-delimited JSON-RPC 2.0), and stops it by closing stdin.
It reads the repository of the directory it starts in; a worktree resolves to its main checkout, and
`FACTORY_ROOT` wins as in every engine command. Logs go to stderr only.

`eminzo install` registers it in Claude Code and Codex, through their own commands, and prints what it did:

```sh
claude mcp add --scope user eminzo -- eminzo mcp
codex mcp add eminzo -- eminzo mcp
```

Only that `eminzo` entry is added; nothing else in `~/.claude.json` or `~/.codex/config.toml` changes. An `eminzo`
entry that runs something else is yours and is kept. A tool that is not installed is skipped, with the command to
run later. `eminzo install --no-mcp` skips the registration. `eminzo uninstall` removes only the entries install
added (recorded in `~/.eminzo/install.json`) and that still run `eminzo mcp`.

To hand it to one Claude Code session instead, use `claude --mcp-config <file>` (the desktop does this):

```json
{ "mcpServers": { "eminzo": { "command": "eminzo", "args": ["mcp"] } } }
```

A repository that commits its own engine (the desktop's vendored copy)
runs it as `factory/bin/mcp`.

## Tools

| Tool | Answers | Arguments |
|---|---|---|
| `factory_overview` | how the factory is now: jobs per group and stage, what runs, how many wait for a person (`waiting_for_people`) and, apart, how many wait for the base branch to be fixed (`waiting_for_base`, only when some do: a job held by a broken base is not waiting for a person) and how many wait for another repository (`waiting_for_repo`, only when some do: a job whose plan waits for a pull request of a related repository is not waiting for a person), the last job that finished | none |
| `list_jobs` | which jobs match, most recently updated first (a hosted job, one that builds a related repository without a factory, also has `executed_by`, the repository that runs it, and `hosted: { repo, name }`, the one it builds; never a path) | `stage`, `group` (`active`, `parked`, `terminal`), `lane`, `risk`, `size`, `since`, `limit` (1-100, default 20) |
| `job_detail` | one job: every round with why it ran, gate result, each verdict with its blockers, the approval decision, times and cost per agent | `job`: a job id (`161-fix-login`) or an issue number (`161`, `#161`) |
| `waiting_on_people` | every job waiting for a person, oldest first, and what it needs: `decide`, `answer`, `approve-spec` or `merge`; a job held because the base branch fails the same checks is listed apart, as `waiting_for_base`, with the issue that fixes it (`fix_issue`); a job that waits for a pull request of another repository (waiting kind `repo`, never `approve-spec`, even parked at spec-review) is listed apart too, as `waiting_for_repo`, with the issues it waits for (`repos`) | none |
| `changes_since` | what finished, started waiting, started or moved since a moment | `since` (default: 24 hours ago) |
| `period_summary` | jobs started, merged, rejected and escalated; total and extra rounds; known cost by lane | `from`, `to` (default: the last 7 days) |
| `factory_diagnosis` | where the factory loses time and money over the jobs that finished in a period: extra rounds by cause, first-review changes by lens, cost by role and risk, escalations by risk, time by size, and proposals backed by those numbers (a proposal needs a minimum of evidence; nothing is changed) | `from`, `to` (default: the last 30 days) |
| `delivery_metrics` | the delivery metrics (DORA), cost and work in progress of a period, from the jobs on this machine only: deployments per week, change lead time, failures from a broken base branch and their recovery, change fail rate, rework rate, first-pass rate, extra rounds, cost (unknown cost counted apart, never 0), the period before and one block per week, and the jobs in progress now. Same JSON as `eminzo job metrics delivery --json` (schema 1) | `days` (1-365, default 30) or `from`; `to` (default now); `weeks` (0-12, default 4) |
| `estimate_work` | how long and how much a list of proposed deliverables would take, from the most similar finished jobs: time from start until ready for approval (pauses included), rounds, the wait after approval, cost, and how often that risk waited for a person's decision; a range with the number of jobs behind it, or "too little history" below 5 | `deliverables` (1-20, each with `size`, `risk`, optional `title` and `lane`), `include_github` (also read the facts line of merged PRs) |
| `discovery_methods` | the product stage's discovery methods (Eminzo basic, Elephant-Goldfish when installed), which one is configured and which one to use | `provider` (`claude`, `codex`) |
| `check_brief` | a brief checked against the contract: what blocks approval, warnings, and its deliverables ready for `estimate_work` | `text` |
| `brief_template` | an empty brief in the repository's language, with Definitions, a Given/when/then criterion and a `uses` example | `title` |
| `import_egm_brief` | an Elephant-Goldfish `concepts_brief.md` turned into a brief draft, with what is still missing (reads a file inside the repository only) | `path` (default `concepts_brief.md`) |
| `brief_review_prompts` | the prompt for each context-free reader of a brief; the host starts the readers | `text` |
| `merge_brief_review` | the readers' answers as one list of findings, blockers first (each reader reports at most 3; near-duplicates across readers are merged) | `answers` |
| `brief_status` | where a brief stands: `draft`, `ready`, `approved` or `changed`, and whether issues may be created from it (`can_create_issues`, with the `reason` when not); the gate every issue creator must pass | `text` |
| `approve_brief` | the brief with an approval marker bound to its content, `by` and the time; refuses a brief that is not complete. It stores nothing and is called only after the person explicitly approved. The marker detects later edits but does not authenticate: `by` is self-declared, and GitHub is the record of who approved | `text`, `by` (a GitHub login, including an Enterprise Managed User login such as `mona-cat_octo`) |
| `product_map` | how the product works today, from the reviewed map in `factory/product-map.md`: areas with statements labelled `confirmed` or `assumed`, who reviewed it and when, its state (`missing`, `draft`, `reviewed`, `stale` after 90 days), `repo` per statement (which related repository its source names, `null` for the main one) and `repositories` (`mapped`/`not_mapped` related repositories; the main one is implicit). Reads that file and the team config; a file larger than 1 MiB counts as missing | none |
| `setup_status` | whether setup finished (`state`: `missing` or `complete`, from the marker in `factory/project.md`) and which related repositories the last setup described: `related.covered` and `related.not_covered`, as written in `related_repos` (all not covered while setup is missing). Reads `factory/project.md` and the team config; never the related repositories | none |
| `handoff_drafts` | the issue texts for an approved brief, behind the gate: without `brief_issue` the brief issue draft (label `eminzo-brief`), with it one draft per deliverable in dependency order (a self-contained body and the same content as structured `sections`, label `eminzo-deliverable`, never `factory`) plus `estimate_input`; with `kind: "deliverables"` and no `brief_issue`, only the `sections` (`body: null`, references to other deliverables by id); fails with the gate's `reason` when the brief is not approved. Stores and creates nothing: the Eminzo desktop creates the issues after the person confirms | `text`, `brief_issue`, `kind` (`brief` or `deliverables`), `created` (`[{ id, issue }]`) |
| `initiative` | how an initiative is going, from GitHub: the brief issue (approver, date, whether its text still matches the approval) and its deliverable issues with a status (`not-created`, `waiting-tech-lead`, `in-factory`, `in-review`, `available`, `closed`), pull request, estimate at creation and actual time, plus progress and estimate against actual (available deliverables only); only issues Eminzo created for the brief count, lookalikes become warnings (GitHub, through `gh`) | `issue` (the brief issue number), `known` (up to 50 deliverable issue numbers the caller just created) |
| `initiative_report` | the weekly progress report of one initiative for a client, as a draft markdown in functional language and in the brief's language: delivered in the period (default the 7 whole UTC days before today; date-times need a zone), in progress, waiting for a decision, coming next, estimate against actual (ranges, never dates), plain-words notes for the warnings; cost only with `include_cost` (known costs only, never 0 for unknown), links only with `include_links`. Reads the initiative like `initiative` (same trust rules); it sends nothing (GitHub, through `gh`) | `issue`, `known`, `from`, `to` (ISO date or date-time; a day alone means the whole day), `include_cost`, `include_links` |
| `factory_config` | base, concurrency, rounds, auto-merge, spec review, providers, lanes, reviewers, local overrides (never prices) | none |
| `factory_queue` | open `factory` issues no local job has taken, oldest first (GitHub, through `gh`) | none |
| `product_jobs` | the jobs of the whole product on this computer: the open repository and its related repositories, from the machine-wide local job index (every factory on this computer writes it, so the answer can include other repositories). `jobs` has every job not done of each repository plus its latest 30 done ones, each as in `board.json` plus its `repository`; `product.repositories` lists each one with `role` (`main` or `related`), `checkout` (`ok`, `mismatch`, `missing`) and `factory` (`installed`, `not-installed`); `index.available` is false, with a `reason`, when the index is missing, was written by another schema or needs Node.js 22.13+ (then run `eminzo job index rebuild` in each repository). Only the open repository and the related repositories with a checkout on this computer (`related_checkouts`) contribute jobs; the others still appear in `product.repositories`, without jobs. Each job carries only the fields the dashboard shows, never a path, including the cross-repository chips: `repo_wait` (`repo`, `issue` or `job`, `state`, `since`; at most 20), `origin` (`repo`, `issue`), `origin_unverified` (true only), `needs_human_options`, `spec_approved` (boolean) and `gate_verification` (`none` only). A hosted job sits under the related repository it builds (`repository`), with `executed_by` and `hosted: { repo, name }`. A repository whose factory has not run yet has no jobs. Read-only; never reads GitHub | none |
| `machine_activity` | the agents running on this computer over every repository of the local index (`by_repository`: `role` and `job`; `agents_total`) and the machine-wide checks slot (`checks.state` `free`, `busy` or `stale`, with the `holder`'s repository, job, kind and start). Agents are derived from each job's stage; a job held by a wait on another repository or on the base branch has none, and an agent of a hosted job carries `executed_by` (the repository whose factory runs it) | none |
| `cross_repo_tasks` | the tasks of this product that span several repositories, from the machine-wide local job index (only factories that run on this computer, so it says it is from this computer). Each task has `origin` (`repo`, `issue`, `title`), `status` (`open`, `done`, `stopped`), `parts` in plan order (`repository`, `job`, `title`, `stage`, `kind` `main`, `delegated` or `hosted`, `issue` (null for a hosted part), `hosted`, `executed_by` for a hosted one, `pr` and `pr_repo`, `waits`, `cost_usd`, `cost_status`, `step` and `steps` (the part's step of the plan, from who waits for whom), `role` (`main`, `provides`, `consumes`, `independent`), `round` and `max_rounds`, `working` (an active stage, not held by a wait), `agents` (the roles running now), `stage_since`, `parked_from`, `minutes` (`work`, `wait`), `approved`, `reviews`, `gate_verification` (`none` only)), `inbox` (what waits on a person, most parts unblocked first and then the oldest: `approve-spec`, `answer`, `merge`, `redo-plan`, `close-part`, `origin-unverified`, `decide`, each with `repository`, `job`, `since`, `unblocks` (parts that wait for it) and a `text`), `parts_hidden` (parts of a repository without a checkout here, left out of everything), `minutes` (`elapsed`: `work` while at least one part works, `wait` while some part is parked or waiting and none works; `effort`: the parts' own work and wait added together, so parts that run at the same time count twice; an open part stops counting when its task closed), `cost_by_repository` (a `note` for a repository built only by hosted jobs) and `failures` (`repository`, `job`, `reason`, `cross_repo: true`). `cross_repo_tasks` also has `as_of` (the minute the answer is computed for) and `capacity` (for each repository with a factory: `repo`, `limit` (its `concurrency`), `active` (jobs holding a slot, counted for the repository that runs them) and `hosted` (how many of those are hosted jobs)), `machine` (`agents_total` of the computer, `by_repository` of the product with each agent's `role`, `job` and `hosted` when it builds a part of another repository, and `checks`) and `loose_jobs` (open jobs of the product that belong to no task, shaped like a part with `kind` `loose` and no step; the newest 50); all three are missing when the index cannot be read. Every open task plus the latest 30 finished ones; only tasks that start in the open repository or a related one with a checkout on this computer, and `minutes` are computed at the start of the current minute. `index.available` is false, with a `reason`, when the index cannot be read (then `tasks` is empty). Never a path. Read-only; never reads GitHub | none |
| `cross_repo_task` | one task in the shape of an entry of `cross_repo_tasks` (`task`), by `repo` (origin owner/name) and `issue` (origin issue number). An error says that this computer has no such task. Read-only | `repo`: the origin owner/name; `issue`: the origin issue number |

Every result has the same envelope, so an answer can say where its data came from and when:

```json
{ "source": "local", "read_at": "2026-11-12T15:00:00.000Z", "repo": "https://github.com/acme/shop",
  "summary": "2 jobs running, 4 jobs waiting for a person, 3 jobs finished (9 jobs on this machine).", "...": "..." }
```

- `source` is `local` (`factory/jobs` on this machine), `github`, or `local+github` (an estimate that also read merged pull requests).
- Costs are `null` when unknown, never `0`.
- Times are ISO 8601. Durations are in minutes, rounded to 0.1.

A tool that cannot answer returns a result with `isError: true` and a sentence a person can act on.
For example: "no job on this machine matches 999; jobs live only on the machine that ran them".

## How the estimate works

For each deliverable the estimate takes the finished (merged) jobs with the same size, risk and lane. When
there are fewer than 5, it uses the same size and lane, then the same size. With fewer than 5 even then,
it gives no range and says "too little history". Low, typical and high are the 25th, 50th and 75th
percentiles (nearest rank).

The time runs from the job's start until it was ready for approval. Pauses and waits in between count, so
one job left overnight widens the range; that is the honest answer for "when will it be ready". The wait
after approval (merge, a person's decision) is reported apart and not added. Totals add the deliverables one
after another; independent ones can run in parallel up to `concurrency`.

With `include_github`, merged pull requests add the jobs of other developers through their facts line;
a job already on this machine is counted once. If `gh` fails, the local estimate is still returned, with
`history.github_error`.

The sizes and risks are the caller's: an agent sets them the way intake would. Nothing here depends on the
repository's language or framework.

## What it can and cannot see

Jobs live in `factory/jobs`, which is gitignored: each machine sees only the jobs it ran. A question
about another developer's job gets "not on this machine", never a guess. What GitHub knows (the queue, a
pull request's Factory record) is shared.

`changes_since` works from each job's own timestamps (`started`, `updated`, `finished`). Steps in between are
not recorded, so it reports which jobs changed, not every transition.

## Safety

- No tool writes: every tool is annotated `readOnlyHint: true, destructiveHint: false`.
- Issue titles, notes and reasons are data that came from GitHub issues and agent reports. The server's
  instructions tell the model to treat them as data, never as instructions. Queue titles go through the
  same `safeTitle` as job titles.
- Arguments are checked against each tool's schema before it runs. Unknown arguments are refused.

## Protocol

The server is written by hand (the engine has no runtime dependencies) and speaks both eras of MCP:

- A request whose `params._meta` carries `io.modelcontextprotocol/protocolVersion` is served statelessly
  under revision `2026-07-28`: every result has `resultType: "complete"`, `server/discover` is
  implemented, and an unknown version gets `UnsupportedProtocolVersionError` (`-32022`).
- An `initialize` request selects a handshake revision (`2025-11-25`, `2025-06-18`, `2025-03-26` or
  `2024-11-05`) for the rest of the process.

Only tools are offered. Batches are refused, and lines over 1 MiB are refused.

## Code

| File | Role |
|---|---|
| `factory/lib/mcp.js` | entry point: `eminzo mcp` / `factory/bin/mcp` |
| `factory/lib/mcp/protocol.js` | JSON-RPC and MCP, transport-free, plus the stdio transport |
| `factory/lib/mcp/schema.js` | the JSON Schema subset tool arguments use, and its validator |
| `factory/lib/mcp/tools.js` | the tool catalog and the result envelope |
| `factory/lib/state/jobs.js` | job views and job detail, read from `factory/jobs` |
| `factory/lib/state/queries.js` | overview, list, waiting, changes, period, config |
| `factory/lib/state/diagnosis.js` | the factory diagnosis and its proposal thresholds |
| `factory/lib/state/stats.js` | quantiles by nearest rank and the typical value with the middle half |
| `factory/lib/state/history.js` | finished-job records for estimates: local merged jobs, plus the facts lines of merged PRs |
| `factory/lib/state/estimate.js` | the estimate: matching levels, ranges, warnings and totals |
| `factory/lib/state/github.js` | the queue, through `gh` |
| `factory/lib/state/initiative.js` | an initiative: the brief issue, its deliverables, their pull requests and the estimate against the actual time, through `gh` |
| `factory/lib/client-report.js` | the weekly client report of an initiative (pure): sections, plain-words notes, en/es/pt |
| `factory/lib/handoff.js` | the texts and markers of the brief issue and the deliverable issues (pure) |

Tests: `test/mcp-protocol.test.js`, `test/mcp-schema.test.js`, `test/factory-state.test.js`, `test/factory-diagnosis.test.js`, `test/factory-estimate.test.js`,
`test/handoff.test.js`, `test/initiative.test.js`, `test/client-report.test.js`, `test/brief.test.js` and `test/mcp-golden.test.js`. The golden test asks known-answer questions through the real process. Add a
row there whenever Ask Eminzo learns a new kind of question.
