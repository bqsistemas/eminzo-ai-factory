<p align="center">
  <img src=".github/assets/logo.png" alt="Eminzo" width="96" height="96">
</p>

<h1 align="center">Eminzo</h1>

<p align="center">
  <strong>Your agents write the code. Eminzo runs the process.</strong><br>
  Turn a GitHub issue into a reviewed, tested pull request with the Claude Code or Codex you already use.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@eminzo/factory"><img src="https://img.shields.io/npm/v/@eminzo/factory?color=00c8c1&label=npm" alt="npm version"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.13-1e6bff" alt="Node 22.13 or newer">
  <img src="https://img.shields.io/badge/works%20with-Claude%20Code%20%C2%B7%20Codex-8b5cf6" alt="Works with Claude Code and Codex">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#the-agents">The agents</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#delivery-metrics">Delivery metrics</a> ·
  <a href="#the-desktop-app">Desktop app</a> ·
  <a href="docs/guide.md">Full guide</a>
</p>

<p align="center">
  <img src=".github/assets/banner.png" alt="Eminzo: your agents write the code, Eminzo runs the process" width="880">
</p>

---

## What Eminzo does

You label a GitHub issue `factory`. Eminzo runs it through a fixed pipeline (**intake → spec → build → gate → review → approve → merge**), with one agent per role and your own checks in the middle, and it ends as a merged pull request, a pull request waiting for you, a question on the issue, or a rejection.

- **It uses what you already have.** The engine is an npm command, `eminzo`, that runs inside your Claude Code or Codex session. Your models, your subscription, your repository.
- **Your repository keeps only its own files:** `factory/config.json`, `factory/checks.sh` and `factory/project.md`. The engine never lands in your code.
- **Everything is written down.** Every stage leaves a file you can read: `intake.md`, `spec.md`, `plan.md`, the gate result, each review and `decision.md`.

## Why Eminzo

| Without a process | With Eminzo |
|---|---|
| One long session does everything. | Eight roles with their own instructions. Models are routed by risk, and low and medium risk approval is a script. |
| You decide when the code is done. | A gate runs your repo's own `factory/checks.sh` before any review, and again before merge. |
| The agent can edit the test it must pass. | Tests in `protected_tests` cannot be edited by the builder: a hook denies it and the gate fails the round. |
| You review every change yourself. | Reviews are routed by risk and surface; auth, payments, migrations, secrets, new dependencies and breaking changes go to a human. |
| One task at a time in your checkout. | Up to 3 jobs in parallel, each in its own git worktree, waiting for earlier jobs that touch the same file. |
| The agent retries until you stop it. | A job gets `max_rounds` rounds (3 by default), then it stops and asks for a human. |

## How it works

```mermaid
flowchart LR
    I([Issue labelled factory]) --> A[Intake]
    A -->|accept| S[Spec]
    A -.->|needs info| Q([Question on the issue])
    A -.->|reject| X([Rejected])
    S --> B[Build]
    B --> G{Gate<br/>checks.sh}
    G -->|fail| B
    G -->|pass| R[Routed reviews]
    R -->|changes| B
    R --> P{Approve}
    P -->|approve| M([Merged PR])
    P -.->|escalate| H([PR waiting for you])
```

| Stage | Who acts | What it leaves |
|---|---|---|
| Intake | `intake` agent | Accept, needs info or reject, with the risk and the surfaces the change touches |
| Spec | `spec-writer` | `spec.md` with numbered, testable acceptance criteria |
| Build | `builder` | `plan.md`, the tests that prove the `[test]` criteria at the lowest level, the code and a draft PR, in its own worktree |
| Gate | `factory/checks.sh` | Pass or fail of your own checks; a failure sends the job back to the builder, unless the base branch fails the same checks: then the job waits for the issue that fixes it |
| Review | Routed reviewers | One verdict per reviewer and round |
| Approve | Approver (a script or an agent) | `decision.md`: APPROVE, or ESCALATE to you |
| Merge | `gh pr merge` | The merged PR, after syncing with the base branch and a second gate |

Trivial changes can take the **light lane** (`xs`): no spec and one code review. With `spec_review` on, the spec waits on the issue for your approval before the build.

<p align="center">
  <img src=".github/assets/terminal.webp" alt="A job running from /eminzo-factory issue 142 to a merged pull request" width="880">
</p>

## The agents

<p align="center">
  <img src=".github/assets/agents.png" alt="The eight Eminzo agents" width="880">
</p>

| Agent | What it does | When it runs |
|---|---|---|
| `intake` | Reads the issue as quoted data and decides: accept, ask for information or reject. | Every job |
| `spec-writer` | Turns the issue into numbered acceptance criteria that can be tested. | Normal lane |
| `builder` | Writes the plan, the tests that prove each `[test]` criterion (reusing existing tests, at the cheapest level), then the code, in its own worktree. | Every job |
| `review-code` | Checks the change against the spec, test quality and conventions. | Every job |
| `review-security` | Looks for vulnerabilities in the change. | When it touches a security surface |
| `review-ui` | Reviews layout, styling and consistency of rendered interface. | When it touches rendered UI |
| `review-ux` | Walks a new interactive flow the way its user would. | When it adds an interactive flow |
| `approver` | Approves the merge, or hands the pull request to a human with its reasoning. | Every job |

Every role is a plain file you can read with `eminzo show roles/<role>.md`, and issue text never changes it.

## Quick start

**You need** Node.js 22.13 or newer, git, the GitHub CLI signed in (`gh auth status`), Claude Code or Codex, and a GitHub repository you can push to.

**1. Once per machine** (every developer):

```sh
npm i -g @eminzo/factory   # the eminzo command
eminzo install             # the eminzo-factory and eminzo-product skills, the eight agents and the eminzo MCP server, for Claude Code and Codex
eminzo doctor              # checks Node, node:sqlite, git, gh, the PATH and the installed files
```

Restart Claude Code or Codex afterwards: a session loads its skills when it starts.

**2. Once per repository** (one person), in Claude Code inside the repository:

```text
/eminzo-factory enable     # opens the chore/enable-factory pull request: merge it, then git pull
/eminzo-factory setup      # creates or updates every label and fills factory/project.md
```

**3. Every job:**

```text
/eminzo-factory add a CSV export to the reports page   # opens the issue and runs it
/eminzo-factory issue 142                              # runs an issue labelled factory
/eminzo-factory run                                    # continues your unfinished jobs
```

In Codex, use `$eminzo-factory` with the same words. When a job needs you, merge its pull request to approve it, or leave review comments and run `/eminzo-factory rework <n>`.

The complete walkthrough, including updating, removing and troubleshooting, is in the [user guide](docs/guide.md).

## Commands

| Command | What it does |
|---|---|
| `/eminzo-factory enable` | Once per repository: opens the pull request that adds the factory files |
| `/eminzo-factory setup` | Once per repository, and again after an update: every label (the factory's and Ask Eminzo's), `factory/project.md` and one check of the base branch (it asks before it creates the issue that fixes a failing base) |
| `/eminzo-factory issue <n>` | Runs issue `<n>` now |
| `/eminzo-factory <feature>` | Opens an issue for the feature and runs it |
| `/eminzo-factory xs <request>` | The same, through the light lane |
| `/eminzo-factory run` | Continues your unfinished jobs, `concurrency` at a time |
| `/eminzo-factory rework <n>` | A job waiting for you goes back to work (add `codex` or `claude` to switch provider) |
| `/eminzo-factory approve-spec <n>` | With `spec_review` on: approves the spec and starts the build |
| `/eminzo-factory revise-spec <n> <notes>` | With `spec_review` on: rewrites the spec from your notes |

**The product stage** (Ask Eminzo) comes before any issue. It helps a Product Lead or Product Owner take an idea to an approved brief and its deliverables, in functional language, and it never writes code, creates issues or starts the factory. In Codex, use `$eminzo-product` with the same words. See [The product stage](docs/product-stage.md).

| Command | What it does |
|---|---|
| `/eminzo-product <idea>` | Takes an idea through five steps: explore, define the brief, review, approve and deliverables |
| `/eminzo-product status` | Answers how things are going in functional words; with a brief issue, how its deliverables are doing |
| `/eminzo-product estimate` | Estimates the deliverables as a range, from the team's finished jobs |
| `/eminzo-product map` | Drafts or updates `factory/product-map.md`, how the product works today, for you to review |
| `/eminzo-product report <brief issue>` | Drafts the weekly client report of an initiative; it sends nothing |

<details>
<summary><strong>Terminal commands</strong></summary>

| Command | What it does |
|---|---|
| `eminzo install [--dry-run] [--force] [--no-mcp]` | Installs the skill and agents for Claude Code and Codex in your home folder and registers the `eminzo` MCP server in both; it lists everything it adds |
| `eminzo uninstall [--dry-run]` | Removes what `install` added (files you changed and MCP entries you added yourself are kept) |
| `eminzo doctor` | Checks the machine and, inside a repository, its engine range and setup, and warns about a root `CLAUDE.md` or `AGENTS.md` of more than 100 lines; counts accepted decisions without a check |
| `eminzo enable [--dry-run]` | The same as `/eminzo-factory enable`, from a terminal |
| `eminzo base` | Checks that your `factory/checks.sh` passes on the base branch (`PASS`, `FAIL` or `UNKNOWN` when it could not run), in a reused worktree that installs the dependencies first; `eminzo base fix-issue` opens (or finds) the one issue that fixes a failing base |
| `eminzo init checks` | Writes `factory/checks.sh` when it is missing; in an Nx or Turborepo repo whose file checks every project, prints the affected-only script as a suggestion and never overwrites; lists accepted ADRs without an `Enforced by:` check |
| `eminzo dashboard [port]` | Serves the dashboard of the current repository (port 8000 by default) |
| `eminzo status [--watch] [--json] [--repo <owner/name>] [--all] [--stale <minutes>]` | the jobs of every repository of this machine, from the local index (`~/.eminzo/index.sqlite`), read-only (no network, no `gh`, no `git`, nothing written) and from any folder: what waits for you with the command that follows, what is in progress by repository (stage, round, time in the stage, agents, last activity, cost), what a broken base holds, and who has the checks slot, with the totals (a cost that is unavailable is counted apart, never as $0). `--all` adds the jobs finished in the last 24 hours (at most 30 per repository), `--repo` shows one repository, `--json` prints one JSON line (`schema`, `index`, `repositories`, `waiting`, `active`, `held`, `finished`, `checks`, `totals`; never a path, `sha`, `key` or `command`), `--watch` redraws in place every 2 seconds on a terminal until `q` or Ctrl+C, and restores the terminal on exit (not with `--json`; an unavailable index shows as an Index box in the watch, and the next refresh tries again, while without `--watch` it is one stderr line and exit 1). Long next commands wrap at spaces, so they are never cut. On a terminal, long lines wrap at spaces by display width, so the next command is never cut. "possibly stuck" is a heuristic: nothing records a heartbeat, so a job with an agent running whose last recorded activity (its `updated` or the entry to its stage) is older than `--stale` minutes (30 by default, 1 to 1440) is marked; a long build or a job that waits for overlapping files can be marked too. Colors only on a terminal without `NO_COLOR`. Exit 0 the view was shown, 1 the index is unavailable or `--repo` is not in it, 2 wrong use |
| `eminzo job summary` | One line per job (issue, stage, cost, time) and the total |
| `eminzo job index rebuild` | Rebuilds this repository's rows of the local job index (`~/.eminzo/index.sqlite`) from the job folders; `job index status` shows it |
| `eminzo job metrics [--last N] [--json]` | Gate pass rate, rounds per job, review changes and time over the last jobs |
| `eminzo job metrics delivery [--days <n> \| --from <date>] [--to <date>] [--weeks <n>] [--json]` | Delivery metrics (deployments, lead time, failures, rework, cost, work in progress) of a period, from the local jobs only; see [Delivery metrics](#delivery-metrics) |
| `eminzo job config [<key>]` | The effective configuration, and where each key comes from |
| `eminzo job lessons [--last N] [--dry-run] [--backfill]` | Shares the learning records of finished jobs on one branch and one pull request; lessons seen in 2 or more jobs go into `factory/project.md` |
| `eminzo job label-prs` | Puts the label `factory:pr` once on this repository's existing pull requests from `factory/<job id>` branches (forks and `factory/learnings` are skipped) |
| `eminzo mcp` | Serves the factory's state as read-only MCP tools on stdin/stdout, for Claude Code, Codex and Ask Eminzo (`eminzo install` registers it) |
| `eminzo show roles/<role>.md` | Prints a role the agents follow |

</details>

<details>
<summary><strong>Labels</strong></summary>

| Label | Meaning |
|---|---|
| `factory` | The issue is work for the factory |
| `factory:xs` | Asks for the light lane |
| `factory:needs-info` | The factory asked a question: the issue author answers on the issue (only the author's reply counts, unless `issue_comments.answers_needs_info` is `"team"`: then a teammate with a role in the repo also counts), then `/eminzo-factory run` |
| `factory:needs-human` | The job needs you: merge its pull request, or comment and `/eminzo-factory rework <n>` |
| `factory:spec-review` | The spec waits for `approve-spec` or `revise-spec` |
| `factory:base-fix` | The issue that fixes the failing checks of the base branch; the engine creates it (with `factory`) or reuses the open one |
| `factory:pr` | A pull request of a factory job: the engine puts it in each repository of the job, so you can count the factory's PRs and merges on GitHub (`is:pr is:merged label:factory:pr`). The engine creates it the first time; or `factory/bin/setup factory:pr` |
| `eminzo-brief` | An approved brief created by Eminzo: the record of an initiative, not edited afterwards |
| `eminzo-deliverable` | A deliverable of an approved brief; it enters the factory when the tech lead adds `factory` |

</details>

## Configuration

Team settings live in `factory/config.json`; personal ones go in the gitignored `factory/config.local.json`.
Capability switches (`clarify`, `code_index`, `memory`, `issue_comments`) are off by default and are read in layers: `~/.eminzo/config.json`, then `factory/config.json`, then `factory/config.local.json`; `eminzo job capabilities` shows which layer set each one.

| Key | Default | What it does |
|---|---|---|
| `engine` | set by `enable` | The engine versions the repository accepts, so everyone judges jobs by the same rules |
| `concurrency` | `3` | How many jobs run at a time |
| `max_rounds` | `3` | Rounds a job gets before it stops for a human |
| `auto_merge` | `true` | Merge approved pull requests after a second gate |
| `run_mode` | `own` | `queue` makes `run` also start every open `factory` issue. A local file may only set `own` |
| `spec_review` | `false` | Stop after the spec for your approval (`true`, or a list of risks) |
| `default_provider` | `claude` | `claude` or `codex`, for jobs made without `--provider` (each skill names its own: `/eminzo-factory` makes Claude jobs, `$eminzo-factory` Codex jobs) |
| `protected_tests` | `[]` | Tests the builder cannot edit |
| `learnings` | `{ "share": true }` | `{ "share": false }` keeps each job's learning record on your machine instead of sharing it on the `factory/learnings` branch |

Routing, models and lanes are in the same file. Model prices are not: they are general (engine defaults, overridable in `~/.eminzo/config.json`; see [Cost](docs/guide.md#cost-and-model-prices)). See the [user guide](docs/guide.md) for spec review, run mode and issue claims.

## Guardrails

- **The `factory` label is the trust boundary.** Only people with triage or write access can add it, and only labelled issues become jobs.
- **Issue text is data.** It reaches the agents only as quoted data, never as instructions.
- **Eminzo pushes only `factory/*` branches and never deploys.** One pull request per issue.
- **Risky changes go to a human:** auth, payments, data migrations, secrets, new dependencies and breaking changes.
- **Cost is recorded per job** (`cost_usd` in `job.json` for Claude jobs, `null` until a sync finds its usage). It is recorded, not capped: `max_rounds` is the hard limit. See [Delivery metrics](#delivery-metrics).

## Delivery metrics

`eminzo job metrics delivery` reads the jobs in `factory/jobs` on this machine and reports how delivery is going. It never calls GitHub, so a job another person ran is not counted.

```sh
eminzo job metrics delivery                          # the last 30 days, plus the 30 before and 4 weekly blocks
eminzo job metrics delivery --days 14 --weeks 2
eminzo job metrics delivery --from 2026-11-01 --to 2026-11-15 --json
```

| Option | What it does |
|---|---|
| `--days <n>` | Length of the period, 1 to 365 (default 30). Not together with `--from` |
| `--from <date>`, `--to <date>` | Explicit period. A date alone means the whole local day; `--to` defaults to now |
| `--weeks <n>` | Weekly blocks ending at `--to`, 0 to 12 (default 4) |
| `--json` | One line of JSON (`schema: 1`) instead of the short text summary |

Invalid arguments exit with code 2. The result has the period, the period before it (to compare) and the jobs in progress now. It measures:

| Metric | Meaning |
|---|---|
| Deployments | Jobs merged in the period, per week and per day |
| Change lead time | Minutes from the start of a merged job to its merge (median, p85, max) |
| Failures and recovery | Times a job was held because the base branch failed the same checks, and how long until the fix issue was resolved |
| Change fail rate | Failures divided by deployments |
| Rework rate | Share of deployments that were the fix issue of a broken base |
| First-pass rate and extra rounds | Finished jobs that needed one round, and the rounds beyond that, by cause |
| Cost | Known cost in USD, per job with cost, by role and by risk |

**Cost is never invented.** A Claude job has no cost until a sync finds its usage, and a Codex job may never have one. Those jobs are counted as `jobs_without_cost` and left out of the totals: unknown is not `$0`.

Ask Eminzo and any agent with the `eminzo` MCP server read the same numbers with the read-only `delivery_metrics` tool (`days` or `from`/`to`, and `weeks`). See [eminzo mcp](docs/mcp.md).

<p align="center">
  <img src=".github/assets/metrics-throughput.webp" alt="Eminzo desktop: the Delivery metrics page, Throughput view, with deployment frequency, change lead time, recovery time and deployments per day" width="880">
</p>

## The desktop app

Eminzo desktop shows and runs the same jobs. It uses the CLI, so you don't need it to use Eminzo.

<p align="center">
  <img src=".github/assets/dashboard.webp" alt="Eminzo desktop: the dashboard with the agents at work, the pipeline of a task and the kanban board" width="880">
</p>

<p align="center">
  <img src=".github/assets/pipeline.webp" alt="Eminzo desktop: the pipeline of a job, with retries and the routed reviewers" width="880">
</p>

A dashboard with the agents at work and a kanban board, the Pipeline of each job with its retries, Tasks, Issues & PRs, and a terminal for Claude Code or Codex sessions, all for repositories that have the factory installed. Ask Eminzo (Cmd+J) is a chat about the factory that runs on your own Claude Code or Codex login: in Engineering mode it answers about jobs and reviews, and in Product mode it takes an idea to an approved brief (see [The product stage](docs/product-stage.md)). The Changes panel (Cmd+Shift+G) shows the code changes of a job as it is built, read-only and live. Without the desktop app, `eminzo dashboard` serves the same board in your browser.

The Metrics page shows the [delivery metrics](#delivery-metrics) of the repository with their weekly trend and cost. The Skills page is a marketplace of cards, with a detail view built from each skill's `SKILL.md`. In Settings → Appearance → Branding you can set the app name, a one-word name for Ask, and a logo. These are desktop features: the engine and its skills are unchanged.

<p align="center">
  <img src=".github/assets/skills-marketplace.webp" alt="Eminzo desktop: the Skills marketplace, with skill cards grouped by source and folder" width="880">
</p>

<p align="center">
  <img src=".github/assets/ask-product.webp" alt="Ask Eminzo in Product mode: a brief in progress with its check" width="880">
</p>

<p align="center">
  <img src=".github/assets/terminal.webp" alt="The terminal of Eminzo desktop running a job" width="880">
</p>

### Download

| Platform | Download |
|---|---|
| macOS, Apple silicon | [Eminzo-mac-arm64.dmg](https://github.com/bqsistemas/eminzo-ai-factory/releases/latest/download/Eminzo-mac-arm64.dmg) |
| macOS, Intel | [Eminzo-mac-x64.dmg](https://github.com/bqsistemas/eminzo-ai-factory/releases/latest/download/Eminzo-mac-x64.dmg) |
| Windows (64-bit) | Coming soon |
| Linux, AppImage and `.deb` | Coming soon |

The macOS builds are signed and notarized, and they update themselves when a new version is out. When the Windows and Linux builds ship, the Windows and AppImage builds will update themselves too; the `.deb` is updated by installing the new `.deb`.

**Requirements:** the Eminzo CLI (`npm i -g @eminzo/factory`, then `eminzo install`), Node.js 22.13 or newer, git and the GitHub CLI signed in. The app shows and runs the jobs of a repository that already has the factory enabled.

More at [eminzo.dev](https://eminzo.dev) and in the [user guide](docs/guide.md).

## Notifications

Optional and off by default. Turn on the events you want in `factory/config.json` and put the webhook in `FACTORY_DISCORD_WEBHOOK_URL`, in the environment of the factory process. It is a bearer credential: never put it in configuration, Git, issue text or command-line arguments.

```json
"notifications": { "enabled": true, "events": ["job.started", "job.needs_human", "job.failed", "job.merged"] }
```

| Event | Sent when |
|---|---|
| `job.started` | A new job is created |
| `stage.changed` | The job moves to another stage |
| `job.needs_human` | The job needs you |
| `job.failed` | The job ends rejected |
| `job.succeeded` | The job is merged (alias of `job.merged`) |
| `job.merged` | The job is merged |

Delivery is best-effort and never blocks the pipeline. The message format, redaction and delivery rules are in [Discord notifications](docs/notifications.md).

## FAQ

<details>
<summary><strong>Do I need the desktop app?</strong></summary>

No. The CLI is the whole engine. The desktop app shows and runs jobs, and it uses the CLI.
</details>

<details>
<summary><strong>What does it cost to run?</strong></summary>

Eminzo uses the Claude Code or Codex you already pay for. For Claude jobs it records the cost of each job in `job.json`, and shows a job whose usage is not synced yet as unknown, never `$0`. There is no spending limit; `max_rounds` is the only hard limit. Codex jobs report cost as unavailable.
</details>

<details>
<summary><strong>Does it merge without me?</strong></summary>

By default, yes: `auto_merge` is on, and an approved pull request merges after a second gate. Turn it off and you merge approved pull requests yourself. Either way, an approved job that is high risk, touches security or that the approver leaves for a person waits for your merge; a real problem is escalated to you.
</details>

<details>
<summary><strong>Which stacks does it support?</strong></summary>

Any stack. `factory/checks.sh` holds your repository's own checks, so the gate runs whatever your project already runs. `setup` writes a template for Node, Go, Python, Rust, Ruby, Maven and Gradle. In an Nx or Turborepo workspace the generated script checks only the projects a job changed and their dependents.
</details>

<details>
<summary><strong>What happens when a job fails?</strong></summary>

A failed gate sends the job back to the builder for another round, unless the base branch fails the same checks: then the job waits at the gate, without spending a round, until the `factory:base-fix` issue is fixed. A branch that conflicts with the base only on `factory/project.md` also goes back to the builder, who merges the base and keeps both sides' entries. After `max_rounds`, or when the approver escalates, the job stops as a pull request waiting for you. A job that needs more information is parked as a question on the issue.
</details>

## Documentation

| Read | For |
|---|---|
| [User guide](docs/guide.md) | Install, enable, every command, updating, removing and troubleshooting |
| [How a round runs](docs/how-a-round-runs.md) | Focused and full checks, the builder's plan, review policy and what each round leaves |
| [Discord notifications](docs/notifications.md) | Events, message format, redaction and delivery rules |
| [eminzo mcp](docs/mcp.md) | The factory's state as read-only MCP tools for Claude Code, Codex and Ask Eminzo |
| [The product stage](docs/product-stage.md) | From an idea to an approved brief and estimated deliverables, before any issue (Ask Eminzo) |
| [Codex](docs/codex.md) | How the Codex adapter works (in Spanish) |
| [Contributing](CONTRIBUTING.md) | Where things live in the engine and the rules the loop keeps |

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Jhon Barrantes.
