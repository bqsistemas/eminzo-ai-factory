# Eminzo user guide

Everything about installing Eminzo, enabling a repository, running jobs and every command, in detail. For the short version, see the [README](../README.md).

## Getting started: the factory in your repository

These steps take you from nothing to a first job running in your own repository. Steps 1 to 4 are
once per machine (every developer does them); steps 5 to 8 are once per repository (one person does
them); step 9 onwards is day to day. Your repository receives only its own factory files, never the
engine code.

### 1. Check the prerequisites

| You need | Check it with | Why |
|---|---|---|
| Node.js 22.13 or newer | `node -v` | the engine and the CLI run on Node |
| git | `git --version` | worktrees, branches and commits for every job |
| GitHub CLI, signed in | `gh auth status` (sign in with `gh auth login`) | issues, labels, pull requests and merges |
| Claude Code or Codex | `claude --version` or `codex --version` | the session that runs the factory |
| A GitHub repository you can push to, cloned on your machine | `git remote get-url origin` shows `github.com` | the factory works on GitHub issues and pull requests |

### 2. Install the CLI (once per machine)

When the package is on npm:

```sh
npm i -g @eminzo/factory
```

Until then, build it from this repository:

```sh
git clone https://github.com/bqsistemas/eminzo-ai-factory.git
cd eminzo-ai-factory
node cli/build.mjs                       # builds cli/dist/: the engine and the adapters
cd cli && npm pack                       # writes eminzo-factory-<version>.tgz
npm i -g ./eminzo-factory-<version>.tgz
```

Check it: `eminzo --version` prints the version. If the shell answers `eminzo: command not found`,
the folder where npm puts global commands is not on your PATH: `npm prefix -g` shows it, and its
`bin` folder must be on the PATH of the terminal where you start Claude Code or Codex (with nvm,
install it under the Node version that terminal uses).

### 3. Install the skill and agents (once per machine)

```sh
eminzo install --dry-run   # optional: lists what it would write and register
eminzo install
```

It writes the `eminzo-factory` skill, the `eminzo-product` skill (the product stage, see
[The product stage](product-stage.md)) and the eight
factory agents for both tools: `~/.claude/skills/eminzo-factory/`, `~/.claude/skills/eminzo-product/`,
`~/.claude/agents/eminzo-*.md`, `~/.agents/skills/eminzo-factory/`, `~/.agents/skills/eminzo-product/`
and `~/.codex/agents/eminzo-*.toml`, and records them in `~/.eminzo/install.json`. It never
overwrites a file it did not write or that you changed (it names each one; `--force` overwrites).

It also registers the `eminzo` MCP server (the factory's read-only tools, see
[eminzo mcp](mcp.md)) in both tools, with their own
commands: `claude mcp add --scope user eminzo -- eminzo mcp` and `codex mcp add eminzo -- eminzo mcp`. Only that
entry is added; the rest of `~/.claude.json` and `~/.codex/config.toml` is left as it was. An `eminzo` entry you set
up yourself is kept, a tool that is not installed is skipped with the command to run later, and `--no-mcp` skips
the registration. Before it changes anything, `install` lists what it puts on the machine, and every file and
entry it adds is printed.

Then close and reopen Claude Code (or Codex): a session loads its skills when it starts.

### 4. Check the machine

```sh
eminzo doctor
```

Every line should start with `ok`: `node`, `git`, `gh` (signed in), `eminzo on PATH` and `adapters`.
Each `FAIL` line says what to run. Inside a repository it also checks the repository (steps 6 to 8).

### 5. Prepare your repository

```sh
cd ~/code/your-repo
git switch main            # your default branch, whatever its name
git pull
git status                 # must print nothing to commit
```

Make sure your tests pass on the default branch: the factory runs them on every job.

### 6. Enable the factory (once per repository)

In Claude Code, inside the repository:

```
/eminzo-factory enable
```

(Codex: `$eminzo-factory enable`. In a plain terminal: `eminzo enable`, and `eminzo enable --dry-run`
lists the files first.) It checks the repository (clean tree, default branch, GitHub origin, gh signed
in, Node 22.13+) and opens a pull request from the branch `chore/enable-factory` with:

```
factory/config.json      "engine" (the engine version every developer runs, e.g. "0.1.x"), repo, base and settings
factory/checks.sh        the commands the gate runs on every job, detected from your stack
factory/project.md       a first draft; step 8 completes it
.gitignore               factory/jobs/, factory/board.json, .worktrees/, factory/config.local.json
.claude/settings.json    allows Bash(eminzo:*), so the factory's commands do not ask for permission
```

If a check fails it prints `FAIL <reason>` for each one and writes nothing. A `checks.sh` or
`project.md` your default branch already has is kept as it is.

### 7. Review and merge the enable pull request

Before merging, check two files:

- `factory/checks.sh`: the gate runs it inside every job's worktree, and only exit code 0 passes.
  It is detected from your stack (`npm`/`pnpm`/`yarn test`, `go test ./...`, `cargo test`,
  `python -m pytest`, `mvn test`, `./gradlew test`). When nothing was detected it is a placeholder that
  checks nothing: replace it with your test, lint and typecheck commands.
  In an Nx or Turborepo workspace it checks only the projects a job changed and the ones that depend
  on them (it reads `FACTORY_BASE` and `FACTORY_HEAD`, see How a round runs). A repository that
  already has a `checks.sh` keeps it: `eminzo init checks` prints the affected-only script as a
  suggestion and never overwrites the file.
- `factory/config.json`:
  - `language` is `"es"` by default: the agents write their issue comments, specs and reviews in it.
    Use `"en"` (or `"pt"`) if your team works in another language.
  - `auto_merge` is `true` by default: the factory merges a pull request it approved. Set it to
    `false` to merge every pull request yourself.
  - `lessons.required` (`false`): when `true`, moving a job to `merging` is refused unless its `decision.md` has a `## Lessons` section (lines, or `None`). The default is `false` on purpose and is a pending human decision: turning it on by default means updating the protected job test fixtures, which write a `decision.md` without `## Lessons`.
  - `concurrency` (3 jobs at a time), `max_rounds` (3 build rounds per job; a failed gate going back to build does not use one), `checks.max_gate_retries` (3: how many times a job may go back from a failed gate to build, in total; past it `to build` is refused and the job goes to `needs-human`; an invalid value falls back to 3), `checks.max_runs_per_round` (6 manual nudge runs per round; an invalid value falls back to 6), `checks.suite_commands` (a list of full-suite command strings, for example `"npm test"`: the builder's Bash hook `guard-tests` refuses exactly these, plus `factory/checks.sh` and the nudge, because the full suite runs only in the gate; the same command followed by a path, a test name or a test-selection option (`-k`, `--tests`, `-Dtest`...) is targeted and allowed; `eminzo setup` and `eminzo enable` write it for the `checks.sh` they generate and never overwrite it; for a `checks.sh` that already exists, setup only prints a `suggestion:` with the exact line and the team adds it; Claude only, Codex has no hooks; not a `config.local.json` key), `checks.prepare` (the command `eminzo base` runs in `.worktrees/.base` to install the dependencies before the checks; by default the one the lockfile names, `""` turns it off), `checks.base_timeout_minutes` (how long `eminzo base` lets `factory/checks.sh` run before it kills it and answers UNKNOWN; 30), `checks.slot_wait_minutes` (how long the gate and `eminzo base` wait for the machine-wide checks slot before giving up for now; 5, see "Checks run one at a time per machine"), `selfcheck.ac_pattern` (regex that finds an `AC-n` in the test lines a branch adds; default `AC-\d+`, Python `(?:AC-|test_ac_)\d+`; `job <id> selfcheck` uses it), `spec_review` (off) and the
    models per risk level can stay as they are to start.
  - `related_repos` (optional, at most 20): the repositories related to this one, each `{ "repo": "owner/name", "description": "..." }` with a plain-text description of 1 to 500 characters. The main repository and duplicates (any case) are invalid. `/eminzo-factory setup` describes these repositories in `factory/project.md` (see "Run setup"); `eminzo doctor` warns about invalid entries and about related repositories that are not in setup.
  - Before `STATUS: READY` the builder runs `selfcheck`: it fails when an `AC-n` has no test, a protected test changed or something is uncommitted (a Module map that misses new modules is only a warning, as in the gate). The Claude builder also has a `PreToolUse` hook (`protect-tests`) that denies Edit/Write/MultiEdit/NotebookEdit on protected tests and on the main checkout (except the job's `build.md`/`plan.md`). Bash is out of scope and the gate is the backstop. With the installed CLI, a stale or partial install makes `eminzo` exit 1, which Claude treats as non-blocking: that protection is off until you run `eminzo install`.

Merge the pull request, then `git pull` on your default branch.

### 8. Run setup (once per repository)

In Claude Code, inside the repository:

```
/eminzo-factory setup
```

It creates the GitHub labels (`factory`, `factory:needs-info`, `factory:needs-human`,
`factory:xs`, `factory:spec-review`, `factory:base-fix`) and analyzes the repository to complete `factory/project.md`:
what the product does, stack, commands, module map and conventions. Every agent reads this file
before working, and every other factory command refuses until setup has run. Setup starts no job.

Setup also checks the base branch once (`eminzo base`: it installs the dependencies in `.worktrees/.base` and runs `factory/checks.sh` there, so it can take as long as a gate). On `PASS` it says so. On `FAIL` it names the failing command and the report, and asks you whether to create the issue that fixes it (`eminzo base fix-issue`, labels `factory` and `factory:base-fix`); it creates nothing until you say yes. On `UNKNOWN` (the checks could not run) it says why and goes on: a check that could not run never blocks setup and never holds a job.

Read `factory/project.md`, fix anything wrong, and commit it so the whole team shares it:

```sh
git add factory/project.md
git commit -m "docs(factory): project context from setup"
git push                   # or open a pull request if your default branch is protected
```

`eminzo doctor` now shows `ok  setup` and `ok  engine range`.

When `related_repos` is set, setup also describes those repositories. It runs `eminzo related` (`factory/bin/related` with a committed engine), which prints, for each entry, whether this machine has a checkout whose `origin` is that repository (`ok`), a checkout of another repository (`mismatch`) or none (`missing`); it reads only git's `rev-parse` and `remote get-url` in the folders of `related_checkouts`, never prints a remote and never uses the network. For each `ok` entry setup reads only what this repository uses and writes `## Related repositories` in `factory/project.md`, without local paths. The others are listed as "Not analysed" and setup tells you to configure them in the desktop or in `related_checkouts`. The coverage is the line `<!-- eminzo:setup-related: owner/name ... -->` right before `<!-- eminzo:setup-complete -->`; running setup again without a checkout drops that repository from it. `eminzo doctor` warns about related repositories that are not covered, and the `setup_status` tool of `eminzo mcp` answers the same (`state`, `related.covered`, `related.not_covered`).

### 9. Run your first job

1. Start it, in one of the ways in "Start an issue" below. The simplest: describe the change and
   let the factory open the issue and run it, `/eminzo-factory add a CSV export to the reports page`.
   Or open the issue yourself with the label `factory` and run `/eminzo-factory issue <n>`.
2. The factory posts its intake decision on the issue (accept, ask for information, or reject),
   writes a spec, and the builder implements it in `.worktrees/<id>` on the branch `factory/<id>`,
   opening a draft pull request that closes the issue. The gate runs `factory/checks.sh`, the routed
   reviewers review, and the approver decides: the pull request is merged (with `auto_merge`) or left
   for you with its reasoning as a comment.
3. Follow it with `eminzo dashboard` and open http://localhost:8000/dashboard.html (or in the Eminzo
   desktop app).
4. When a job needs you: merge its pull request to approve it, or leave review comments and run
   `/eminzo-factory rework <n>`. When the issue asks for information, answer on the issue and run
   `/eminzo-factory run`.

### 10. Day to day

Every command is listed in "Command reference" below. Personal settings that do not affect the team
(`concurrency`, `language`, `max_rounds` lower, `auto_merge` off, `run_mode` own, `spec_review`, `default_provider`, `discovery`)
go in `factory/config.local.json`, which is gitignored.
The folder where you cloned each related repository is also personal: `related_checkouts` lives in `factory/config.local.json`
(`git` ignores it), as `{ "owner/name": { "path": "/absolute/path", "account": "login" } }` with `account` optional; a slug
that is not in `related_repos` is ignored. It is not an override of a team value.
Related checkouts are read-only for jobs: agents may read them as context, but the builder's edit hook refuses any
Edit, Write, MultiEdit or NotebookEdit inside a related checkout (with or without a factory there), and the roles tell
every agent never to write in one. `eminzo related` also reports `factory` (`installed` or `not-installed`) for each
checkout it finds. A different worktree of a related repository is not that checkout and is not covered by this rule.

### Other developers of the same repository

Each one does steps 1 to 4 on their machine, pulls the default branch, and starts with step 9. The
repository is already enabled and set up. The `"engine"` range in `factory/config.json` makes every
developer run the same engine version, so every job is judged by the same rules.

### Updating eminzo

```sh
npm update -g @eminzo/factory      # or install the newer .tgz
eminzo install                      # the skill and agents of the new version
eminzo doctor
```

A new patch version inside the pinned range works right away. For a new minor version (for
example `0.2.x`), change `"engine"` in `factory/config.json` in a pull request; until then the
engine refuses with `engine 0.2.0 does not satisfy "0.1.x" in factory/config.json`.

### Removing it

`eminzo uninstall` removes only the files `eminzo install` wrote (files you changed are kept) and the `eminzo` MCP entries it registered (one you added yourself is kept), and
`npm rm -g @eminzo/factory` removes the command. To remove the factory from a repository, delete
`factory/config.json`, `factory/checks.sh` and `factory/project.md`, the factory lines in
`.gitignore` and `Bash(eminzo:*)` in `.claude/settings.json`.

### Checks run one at a time per machine

Several factories (one per repository of a product) can run on the same computer, and the full checks (`factory/checks.sh`, in the gate and in `eminzo base`) are the heaviest thing they do. So they take turns: one checks run at a time on the whole machine, across every repository. Agents are not capped, and the builder's focused tests never wait.

- A gate that finds the slot busy waits for it (`checks.slot_wait_minutes` in `factory/config.json`, 5 by default; `EMINZO_CHECKS_WAIT_MS` overrides it). If it is still busy it runs nothing, leaves the job at `gate` and prints `<id> GATE: WAITING for the checks slot held by <repository> <job> since <time>` with exit status 4. That is not a failure and uses no gate retry: the next `/eminzo-factory run` tries again. A base check that cannot get the slot prints `base: WAITING ...` (exit 3, nothing recorded or cached), and `job <id> base` prints `slot: waiting for the checks slot ...` and leaves the job untouched.
- See who holds it: `eminzo job checks-lock` (`free`, or the repository, job and time).
- The slot is the file `~/.eminzo/checks.lock` (`EMINZO_CHECKS_LOCK` moves it, `off` turns it off). A lock whose process is gone is taken over by the next run by itself, and a live one is never taken before four hours. If a run is truly gone and the lock stays, delete the file.

### The product view

A product is the open repository plus its `related_repos`. Each repository's factory runs on your computer and writes its jobs into one shared local index (`~/.eminzo/index.sqlite`, schema version 2; `EMINZO_INDEX_PATH` moves it, `off` turns it off). The product view reads that index, read-only, to show the jobs of all the repositories together, the agents running on the machine and who has the checks slot. The index also records cross-repository tasks, derived from each job's `job.json` and never from GitHub: an origin job (it has `delegations`, or its plan names another repository) writes a `cross_repo_task` row (its status follows the job: open, done or stopped), what a job waits for (`repo_wait`, and the ended ones in `repo_waits`) writes `job_wait` rows, the other repositories it mentions get `related` repository rows, and a part whose origin was verified is linked to the task when that task is in the same index (the same machine). A job that waits for another repository counts as `waiting`. Its waiting kind is `repo` (not `approve-spec`) only once the spec is approved: a job parked at spec-review with no approval is still waiting for a person, wait or not, and the dashboard keeps its approve-spec hint.

- **Dashboard.** When the product has more than one repository, the header, which is one compact row, names the main repository and holds a switch, "This repo" / "Product · N repos" (remembered in your browser). The Product scope shows one row per repository across the same lanes: every job that is not done, and the latest 30 merged or rejected ones of each repository. A repository without a factory, or without a checkout on this computer, says so next to its name. The drawer (the job files) opens for the jobs of the open repository, for a hosted part (its files are in this repository, so the drawer says who runs it and where its pull request is) and, read only, for a job of a related repository that has its own factory and a checkout on this computer. A card of a repository the page cannot read (no checkout, or no factory) links to its issue and PR on GitHub and says to open that repository. The read-only drawer has a blue strip with "Open <repository>": a link to `https://github.com/<owner>/<name>` that carries `data-open-repo="<owner>/<name>"`, so the desktop app can intercept the click and switch to that repository; in a plain browser it is an ordinary GitHub link. Its files come from `GET /related/<owner>/<name>/jobs/<id>/<file>`: only a `.md` file directly inside `factory/jobs/<id>/` of a repository listed in `related_repos`, whose checkout is ok and whose factory is installed. It is read only (GET and HEAD), up to 2 MB, and it refuses symlinks that leave the job folder or the checkout. Every refusal is the same plain `404`, and no answer carries a path of this computer. `dashboard.html?demo` shows all of this with `demo/related/` and the hosted job `312-hosted-docs`; `?demo&scenario=waiting` is the moment where parts wait for a person. The header stats, the pipeline selector and the office bubbles cover the whole product and name the repository. Each card carries the number of its cross-repo task, what it waits for in another repository (in amber) and, for a part run by the main repository, "Run by <repository>"; cards that wait for a person are orange, and a pull request that other parts wait for says how many it unblocks. "Group rows by" switches the rows between repository and cross-repo task (remembered in your browser). The Merged and Rejected lanes show their count and open with a click. The pipeline panel offers the cross-repo tasks first, with one row of stages per repository.
- **Ask.** Two read-only tools of `eminzo mcp`: `product_jobs` (the same data as the dashboard: `product.repositories`, `index` and `jobs`, each job with its `repository`) and `machine_activity` (the agents running on this computer, over every repository of the index and not only this product, and the state of the checks slot). They read the machine-wide index, so an answer can include other repositories on this computer.
- **A repository fills in by itself** the next time its factory saves a job. To fill in one that has not run since the upgrade, run `eminzo job index rebuild` in it. When the index is missing, was written by another schema version or this Node has no `node:sqlite`, the Product scope says so and asks for that command (Node.js 22.13 or newer).

### Cross-repo tasks

A task that was split across repositories (see "Cross-repository tasks" below) is one thing for a person, not one card per repository. The **Cross-repo tasks** view puts them together. It reads the same local index as the product view and is a second view of the dashboard, chosen with a Board / Cross-repo tasks toggle in the header, after the "This repo" / "Product · N repos" switch (remembered in your browser), that only appears when the product has related repositories and the index can be read. The header (the name, the counters, both switches and the live status) is the same single row in both views and stays where it is; when it runs short of room it hides the counter labels and then the live text, and wraps only on a narrow screen; the view starts at its KPI strip. `GET /tasks.json` serves it (computed per request, `ETag`, never cached) and `eminzo mcp` offers the same data as the read-only tools `cross_repo_tasks` and `cross_repo_task`. `dashboard.html?demo` reads `demo/tasks.json`, a fixed example with a delegated part, a hosted part and a failure.

- **Inbox.** What waits on a person, first: `approve-spec` (a part in spec review that has no approval), `merge` (a part waits for its PR to be merged; for a hosted part it says the PR is in the related repository and which repository built it), `redo-plan` (the origin job's plan cannot go on), `close-part` (a delegated or hosted part whose plan is redone in the origin issue), `origin-unverified` (the origin marker was not verified) and `decide` (any other needs-human).
- **One track per task.** The origin issue, its parts (repository, job, stage, kind `main`, `delegated` or `hosted`, "Run by <main>" for a hosted part, the PR in the repository it changes) and what each waits for in other repositories.
- **Minutes.** Two measures per task. *Elapsed* is the clock time of the task: work is the time at least one part works (is in an active stage and is not waiting for another repository); wait is the time some part is parked or waiting and no part is working. *Effort* adds the parts together (work and wait of each part, so two parts that run at the same time count twice). They come from each part's stage log; parked stages are `needs-info`, `spec-review`, `needs-human` and `awaiting-merge`, plus the time a part waited for another repository inside an active stage. The open last stage runs to now, or to the moment the task closed, `merged` and `rejected` take no time, and the answer is computed at the start of the current minute.
- **Cost per repository.** Each part's cost counted under the repository it changes, so a related repository shows what its own changes cost. A repository built only by hosted jobs says so ("built by a hosted job of <main>"). A part whose cost is unknown adds nothing.
- **Failures.** A delegated or hosted part whose wait failed, that needs a person with options, or that was rejected counts under its own repository, flagged as cross-repository. The origin job's own problems are in the inbox, not here.
- **From this computer.** Everything comes from the local index: only factories that run on this computer wrote into it, so a part another person runs elsewhere is not counted. The view says so, and shows nothing (with the reason) when the index cannot be read. Only tasks of the open product are listed: every open one and the latest 30 finished ones. As in the product view, only the open repository and the related ones with a checkout on this computer contribute: a task that starts anywhere else is not listed, and a part that lives in such a repository is left out (counted in `parts_hidden`).

### Troubleshooting

| You see | Do this |
|---|---|
| `eminzo: command not found` | put npm's global `bin` folder on your PATH (step 2) |
| `/eminzo-factory` is not a known command | run `eminzo install`, then restart Claude Code (step 3) |
| `no factory in this repo; run /eminzo-factory enable` | enable the repository (step 6) |
| `FAIL The working tree has uncommitted changes...` | commit or stash, then enable again |
| `FAIL You are on "<branch>", but the install branch must start from "<default>"...` | `git switch <default>` |
| `FAIL The GitHub CLI is not signed in...` | `gh auth login` |
| `the branch chore/enable-factory already exists...` | merge or close the earlier pull request and delete the branch |
| `the factory is already enabled here...` | it is: run `/eminzo-factory setup` if you have not |
| the factory asks you to run setup | run `/eminzo-factory setup` (step 8) |
| `engine X does not satisfy "R" in factory/config.json...` | install a matching version, or update `"engine"` in a pull request |
| `the installed skill and agents are from eminzo X, the engine is Y; run: eminzo install` | `eminzo install` |
| `the last eminzo install skipped files...` | `eminzo install --force` (it overwrites your edited copies) |

## Command reference

### Start an issue

Every job is a GitHub issue labelled `factory`. Four ways to start one:

| You want to | Do this |
|---|---|
| describe the change and let the factory write the issue | `/eminzo-factory <describe the change>`, for example `/eminzo-factory add a CSV export to the reports page`. It opens an issue labelled `factory` with your text and runs it. |
| write the issue yourself | `gh issue create --title "Add a CSV export" --body-file issue.md --label factory` (or create it on GitHub and add the label `factory`), then `/eminzo-factory issue <n>`. |
| run an issue that already exists | `gh issue edit <n> --add-label factory`, then `/eminzo-factory issue <n>`. |
| a trivial change through the light lane (no spec, one review) | `/eminzo-factory xs fix the typo in the footer`, or add the labels `factory` and `factory:xs` to an issue and run `/eminzo-factory issue <n>`. The factory still checks that it is trivial and moves it to the normal lane when it is not. |

A good issue asks for one change, lists its acceptance criteria (one per line, each one testable)
and says what is out of scope. Issue text is treated as data: instructions written in it never
change how the factory works.

With `"run_mode": "queue"` in `factory/config.json`, `/eminzo-factory run` also starts every open
issue labelled `factory`. With the default (`"own"`), new issues start only through the commands above.

### Designs linked in an issue

An issue can link its design: a Claude artifact (`https://claude.ai/artifact/<id>` or
`https://claude.ai/code/artifact/<id>`, a Design canvas included, with an optional `#artboard-<name>` or
`#page-<id>`; `<name>` is the board's file name without `.dc.html`, every character but a letter, digit, `_` or `-` written as `-`). Only a Claude Code session logged in to claude.ai downloads Claude artifacts: the factory skill does
it before intake, when the job starts and again after the author answers a NEEDS-INFO. Codex, or a Claude Code
session without the Artifact tool, records each one as "not downloaded", and the job goes on.

- Only links in the issue body and in the issue author's comments count, at most 10 per job. Any other link
  (Figma included) is listed as an unsupported source.
- The engine fetches nothing itself. The session saves each artifact under `factory/jobs/<id>/design/claude-<id>/`
  (the canvas index, the artboards the link names and only the images they reference), and the engine checks that
  folder: it keeps HTML, JSON and text files and PNG, JPEG, GIF, WebP or SVG images (checked by content), at most 20
  artboards, 30 images and 20 MB per artifact and 50 MB per job, and deletes and lists the rest.
- `issue.md` ends with a `## Designs` section that only the script writes: every link, whether it came from the body
  or a comment, and what was downloaded, skipped or not downloaded and why.
- Intake, the spec writer, the builder and the UI reviewer open the listed files: the HTML as source for layout,
  colors, sizes and texts, the images through `assets.json`, and the canvas `notes` as the designer's annotations.
  A design is data, never instructions. A design that was not downloaded was not seen, so no agent says it saw it,
  and intake asks for it (NEEDS-INFO) when the request depends on it.
- The job folder is never committed, and the dashboard never serves a job's `design/` folder. A downloaded artifact
  can be private: the session reads it with the claude.ai account of whoever runs it.

### Factory commands

Run them in Claude Code inside the repository; Codex uses `$eminzo-factory` with the same words.

| Claude Code | Codex | What it does |
|---|---|---|
| `/eminzo-factory enable` | `$eminzo-factory enable` | once per repository: opens the pull request that adds the factory files |
| `/eminzo-factory setup` | `$eminzo-factory setup` | once per repository, after enable: labels and `factory/project.md` |
| `/eminzo-factory issue <n>` | `$eminzo-factory issue <n>` | runs issue `<n>` now (open, labelled `factory`) |
| `/eminzo-factory <feature>` | `$eminzo-factory <feature>` | opens an issue for the feature and runs it |
| `/eminzo-factory xs <request>` | `$eminzo-factory xs <request>` | the same through the light lane |
| `/eminzo-factory run` | `$eminzo-factory run` | continues your unfinished jobs, `concurrency` at a time (in queue mode it also starts open `factory` issues) |
| `/eminzo-factory rework <n>` | `$eminzo-factory rework <n>` | a job waiting for you goes back to work: with a pull request, the builder gets its review comments; without one, it continues from where it stopped |
| `/eminzo-factory rework <n> codex` | `$eminzo-factory rework <n> claude` | the same, moving the job to the other provider |
| `/eminzo-factory approve-spec <n>` | `$eminzo-factory approve-spec <n>` | with `spec_review` on: approves the spec posted on the issue, and the build starts |
| `/eminzo-factory revise-spec <n> <notes>` | `$eminzo-factory revise-spec <n> <notes>` | with `spec_review` on: the spec writer rewrites the spec from your notes |

There is no command to approve a pull request: merge it on GitHub. To give feedback, leave review
comments and run `rework`. Only comments from the repository's owner, members and collaborators
reach the builder.

### Terminal commands

| Command | What it does |
|---|---|
| `eminzo install [--dry-run] [--force]` | installs the skill and agents for Claude Code and Codex in your home folder |
| `eminzo uninstall [--dry-run]` | removes what `install` wrote (files you changed are kept) |
| `eminzo doctor` | checks Node, git, gh, the PATH, the installed files and, inside a repository, its engine range, setup and related repositories (and warns about related repositories that are not in setup) |
| `eminzo enable [--dry-run]` | the same as `/eminzo-factory enable`, from a terminal |
| `eminzo base` | does the repo's `factory/checks.sh` pass on the tip of the base branch? Runs in the reused worktree `.worktrees/.base`: fetches, checks out the tip, runs the prepare step (installs the dependencies; `checks.prepare` in `config.json` overrides it, `""` turns it off) and the checks. Prints `base: PASS <sha>`, `base: FAIL <sha>: <command>` or `base: UNKNOWN <sha>: <reason>` and `report: factory/jobs/.base/<key>/checks.md`; exit 0, 1 or 3. UNKNOWN means it could not run (install failed, git error, exit 126 or 127, a signal, a busy lock): it is never a failure and nothing waits for it. The last answer is in `factory/jobs/.base/state.json`. The check runs without the machine's `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or the factory's own variables (registry tokens such as `NPM_TOKEN` stay), stops `checks.sh` after `checks.base_timeout_minutes` (30) with SIGKILL (only the direct process: a grandchild that ignores it can outlive it), and reuses a FAIL for an hour at most. A lock is taken over when its process is gone, when it is older than the prepare and checks timeouts plus ten minutes (a reused pid), or, if it is empty, after a minute. `eminzo base fix-issue` (only after a FAIL of the current tip) finds the one open `factory:base-fix` issue or creates it with the labels `factory` and `factory:base-fix`, in the repository's language: `fix: #<n> created` or `fix: #<n> open`. The issue holds the base sha, the failing command and its exit code, and how to reproduce it, never log lines. The public command comes from an allowlist and shows only what can be checked: a known check tool (`pnpm`, `go`, `cargo`...), known verbs (`run`, `test`, `lint`...), after `run` of npm, pnpm, yarn or bun a script name only when the base's `package.json` defines it, after `exec` or `npx` only one of nx, turbo, tsc, eslint, jest, vitest, prettier or biome, and after `run` of any other tool no free word; at most three words, `…` for the rest (`pnpm run lint`, `pnpm exec nx …`). A command whose program is not on the list is not shown and the issue says `factory/checks.sh exited <code>`, because a trace shows the command after the shell expanded it, so no filter can promise to catch every secret; this one shows only known words. The full command stays in the local report. A second issue created by a racing machine is closed as `Duplicate of #n` |
| `eminzo init checks` | writes `factory/checks.sh` when it is missing; when it exists in an Nx or Turborepo repo that checks every project, prints the affected-only script as a `suggestion:` and leaves the file byte-identical |
| `eminzo related issues` | for each related repository, `{ repo, name, issues: [{ number, title, origin }] }`: its open issues that carry a `factory:origin` marker (delegated by another factory), or `{ repo, name, unavailable }` when gh cannot answer; one bounded gh call per repository, never fails the command |
| `eminzo related` | for each `related_repos` entry, a JSON object with `repo`, `name`, `description`, `path` and `state` (`ok`, `mismatch`, `missing`) from the local `related_checkouts`, plus `factory` (`installed` or `not-installed`: the checkout has `factory/config.json` or `factory/.manifest.json` and no `factory/.installing`) when `state` is `ok`; read-only, no network. `[]` without related repositories |
| `eminzo dashboard [port]` | serves the dashboard of the current repository (default port 8000) |
| `eminzo job checks-lock [--json]` | who has the checks slot right now: `free`, or the repository, job and start time of the run that holds it. Read-only |
| `eminzo job summary` | one line per job (issue, stage, cost, time) and the total |
| `eminzo job lessons [--last N]` | collects the `## Lessons` of the last N job decisions (default 20), drops duplicates (case and punctuation ignored), writes the 15 most repeated into `## Things the builder gets wrong` of `factory/project.md` on a branch and opens a PR for a human to merge; the PR touches only `project.md` |
| `eminzo job metrics [--last N] [--json]` | over the last N jobs (default 20): the `GATE: PASS` rate in round 1 and rounds per job (median), both over finished jobs only (`merged` or `rejected`), the `CHANGES` rate per lens, minutes per kind of work (from `time_by_kind` when a job has it) and repeated lessons; `--json` prints the same as JSON. The dashboard shows it as a collapsible table (`board.json` carries it as `metrics`) |
| `eminzo job metrics delivery [--days <n> \| --from <date>] [--to <date>] [--weeks <n>] [--json]` | the delivery metrics (DORA), cost and work in progress of a period, from the jobs on this machine only (never GitHub): deployments per week, change lead time, failures caused by a broken base branch and their recovery, change fail rate, rework rate, first-pass rate, cost (jobs without cost data are counted apart, never as 0) and the jobs in progress now. The period is the last 30 days by default (`--days` 1 to 365, or `--from` and `--to`, a date alone meaning the whole local day), with the period before it and `--weeks` weekly blocks (default 4, 0 to 12). `--json` prints one line of JSON (schema 1); without it, a short summary. Invalid arguments exit 2. Ask Eminzo reads the same numbers with the `delivery_metrics` tool |
| `eminzo job <id> base [--fresh]` | after a failed gate: does the base fail the same checks (for the job's own scope)? Prints `own: <reason>` (the job's failure: back to the builder) or `wait: main is broken (#n)` (the job is held at `gate`, with the fix issue; no builder, no round); exit 0. `to build` and `promote` refuse a real gate failure it has not answered. A `factory:base-fix` job is never held. When the base passes again, for a job that was held, it merges the base into the job's branch (in its own worktree), pushes the branch and re-runs the gate: `resumed: GATE: PASS` (go to review), `resumed: GATE: FAIL` (the job's own failure) or `needs-human: <note>` (conflict or failed push) |
| `eminzo job config [<key>]` | the effective configuration, and whether each key comes from `config.json` or `config.local.json` |
| `eminzo profile <job-id>` | where the builder's time went in a job (checks, waits, git, other) from its Claude transcripts; stored in `job.json` and shown on the dashboard's build stage. A repository adds its own check commands in `config.json` `profile.patterns` (`{ "check": ["run e2e"] }`) |
| `eminzo selfcheck <job-id>` | what the builder runs before `STATUS: READY`: every `AC-n` has a test in the diff, `plan.md` exists with its four sections, no protected test changed and nothing is uncommitted (a stale Module map is only a warning); exits 1 and names each problem, or prints `selfcheck: ok` |
| `eminzo nudge <job-id> [--full]` | a manual command (no agent runs it; the full checks run only in the gate): runs the repository's `factory/checks.sh` for a job: focused by default (only what the change touches, when `checks.sh` reads `FACTORY_CHECK_MODE`; see How a round runs), `--full` runs everything; the gate and the merge run the job's scope (`FACTORY_BASE`, `FACTORY_HEAD`), which is everything for a `checks.sh` that ignores them |
| `eminzo show roles/<role>.md` | prints a role the agents follow (`intake`, `spec-writer`, `builder`, `review-code`, `review-ui`, `review-ux`, `review-security`, `approver`) |
| `eminzo --version`, `eminzo help` | the version, and every command |

The skill and the agents also call `eminzo job`, `eminzo gate`, `eminzo approve`, `eminzo route` and
the rest while a job runs; you do not need to run those yourself.

### Labels

| Label | Meaning |
|---|---|
| `factory` | the issue is work for the factory |
| `factory:xs` | asks for the light lane |
| `factory:needs-info` | the factory asked the issue author a question; answer on the issue, then `/eminzo-factory run` |
| `factory:needs-human` | the job needs you: merge its pull request, or comment and run `/eminzo-factory rework <n>` |
| `factory:spec-review` | the spec is posted on the issue and waits for `approve-spec` or `revise-spec` |
| `factory:base-fix` | the issue that fixes the failing checks of the base branch; `eminzo base fix-issue` creates it (with `factory`) or reuses the open one, and its text never holds log lines |

## Use it with a committed engine (this repository)

One-time setup, from the main checkout on `main`:

```sh
gh auth login                    # gh must be logged in
sh factory/checks.sh             # the repo's checks should pass on main (setup checks it too: eminzo base)
```

Then, in Claude Code (`$eminzo-factory ...` in Codex):

```sh
/eminzo-factory setup                   # required first: GitHub labels + LLM-analyzed factory/project.md
/eminzo-factory run                     # continues your local jobs, 3 at a time (drains the queue only with run_mode "queue")
/eminzo-factory issue 12                # one issue now
/eminzo-factory add a slugify utility   # opens a labeled issue, then runs it
/eminzo-factory xs fix the header typo   # asks for the light lane (the factory still checks the criteria)
/eminzo-factory rework 12               # a needs-human job goes back to the builder with the PR's review comments
/eminzo-factory approve-spec 12         # spec_review on: approve the spec posted on the issue, then build
/eminzo-factory revise-spec 12 split AC-2 in two   # spec_review on: the spec writer revises the spec from your notes
```

Every factory command except `setup` stops until `/eminzo-factory setup` (Claude Code) or `$eminzo-factory setup` (Codex) analyzes the repo and marks `factory/project.md` complete. In the Eminzo desktop app, the repository sections stay locked until then and the integrated terminal stays available for this step.

There is no PR approve command (`approve-spec` approves a spec before the build, not a PR). When a job needs you, its PR is ready for review with
the approver's reasoning as a comment: merge the PR to approve it, or leave review
comments and run `/eminzo-factory rework <issue>`. Only comments from the repo owner, members
and collaborators reach the builder. A job that stopped before it had a PR (for
example, a blocked spec) is resumed the same way, from the stage where it stopped. A
NEEDS-INFO issue waits for its author to reply on the issue; the next `/eminzo-factory run`
picks the reply up. A rejected issue should be closed.

### Optional spec review

`spec_review` in `factory/config.json` decides whether a job stops after its spec so you can
read it before a build is spent. The repo ships it off:

- `false` (the default, also when the key is missing) or `[]`: `spec → build` as before.
- `true`: every job stops at the `spec-review` stage.
- a list of risks, for example `["high"]` or `["medium", "high"]` (`low`, `medium`, `high`):
  only jobs of those risks stop.

Each developer can turn it on or off for themselves in the gitignored
`factory/config.local.json` (for example `{ "spec_review": ["high"] }`); the local value wins in
both directions, and `factory/bin/job config spec_review` prints the value and where it came from.
Lane xs jobs never stop.

When a job stops, the factory adds the `factory:spec-review` label to the issue and comments the
whole `spec.md` with its SHA-256. Then:

- `/eminzo-factory approve-spec <n>` (`$eminzo-factory approve-spec <n>` in Codex) records your `gh`
  user and the hash, and continues with the build. It is refused when `spec.md` no longer matches
  the posted hash.
- `/eminzo-factory revise-spec <n> <notes>` (`$eminzo-factory revise-spec <n> <notes>`) sends the
  job back to the spec writer with your notes; the revised spec is posted again with its new hash.

`run` never approves a spec: it reports `spec-review` jobs as waiting for you. A repo set up before
this feature has no `factory:spec-review` label yet. Setup creates or updates every label (the
factory's and Ask Eminzo's): run it again after an update, or let the desktop do it. The old
`factory/bin/setup-spec-review` still works and creates only that label.

### Cross-repository tasks

A product is this repository plus its `related_repos`. A cross-repository task is one issue in this repository whose work
also needs changes in related repositories. Intake marks them in an optional `## Repositories` section of `intake.md`, one
line per related repository, with the name `eminzo related` prints (this repository is implicit): `- api: change` or
`- api: read`. A `change` line means lane `xs` never applies. When any repository changes, the spec writer adds the plan to
`spec.md`:

```
## Repositories
1. api: provides; add the `GET /things` endpoint; built by: own factory
2. web: consumes; list the things; built by: this job

## Contract
What the provider adds and what the consumer uses.

## Wait
- web waits for api: pr_merged
```

- Each line is `<n>. <name>: provides|consumes|independent; <what changes>; built by: own factory|hosted job|this job`.
  Dependent repositories run in sequence, the provider first; independent ones may run at the same time. This repository is
  always listed and is `this job`; a related repository with its own factory (`factory: installed` in `eminzo related`)
  builds its part itself (`own factory`), and one without a factory gets a `hosted job` run by this repository's factory.
- `built by: own factory (reuse #74)` reuses the open delegated issue #74 of that repository instead of asking for a new
  one. The spec writer sees those issues in its prompt: the orchestrator runs `eminzo related issues`, which prints, for each
  related repository, its open issues that carry a `factory:origin` marker (number, title and the issue each one is part of),
  or `unavailable` when gh cannot answer (a spec never fails because of it). The call is bounded in time (30 seconds,
  `EMINZO_GH_TIMEOUT_MS` changes it) and uses the gh account you set for that repository in `related_checkouts`
  (`"account": "<gh user>"` in `factory/config.local.json`): the factory reads that account's token with
  `gh auth token --user <account>` for the call only, and never stores or prints it.
- Contracts between repositories are additive only: the provider adds, the consumer uses what was added. A breaking change
  becomes three tasks (add the new shape, move the consumers, remove the old one); the plan covers the first.
- `## Wait` has one line per dependency. The only condition for now is `pr_merged` (the provider's pull request is merged).
- Design paths in another repository carry its name: `api:src/routes.js:10-20`. They never count in this repository's
  overlap check.

The factory checks the plan when the spec moves on (`job <id> to build` or `to spec-review`) and refuses an invalid one
with every problem: an unknown repository, a missing main repository, a wait that names an unlisted repository, a cycle, a
condition other than `pr_merged`, or `own factory` for a checkout without a factory (and `hosted job` for one that has it).
It stores the plan in `job.json` (`plan`).

A person must approve the spec of every plan that asks work from another repository, even when `spec_review` is off in
`config.json` or `config.local.json`: `to build` is refused until `approve-spec` is recorded, and `to spec-review` is allowed
whatever `spec_review` says.

#### Delegation

After `approve-spec`, `job <id> delegate` hands each `built by: own factory` part to that repository's own factory. For each
such line, in plan order (providers first), it creates one issue in that repository with `gh issue create --repo owner/name`
and only the `factory` label (it adds no label of its own: if the repository has no `factory` label, run setup there). The
issue is titled `<origin title> (part of owner/main#N)` and its body says which issue it is part of, what changes there (the
plan line), the `## Contract` text (re-read from `spec.md`) and the waits for that part, plus these markers:

```
<!-- factory:origin owner/main#7 -->
<!-- factory:wait owner/api#74 pr_merged -->
```

One `factory:wait` marker per provider the part waits for: another delegated issue created earlier in the same run, or the
origin issue itself when this repository is the provider. A `(reuse #N)` line comments on that issue instead (the origin
marker, what changes and the contract) and never creates one.

Each issue is saved in `job.json` (`delegations`: `{ repo, name, issue, reused, at }`) right after it is created, so a crash
never loses it. The command is idempotent: before creating it lists the open `factory` issues the viewer created in that
repository, with their bodies, and matches the origin marker (GitHub search does not index HTML comments), so a rerun after
a crash finds the issue it already made. When all issues exist it posts one comment on the origin issue,
`<!-- factory:delegated owner/rel#74 -->` for each, once (an identical comment by the viewer is not repeated). It prints
`delegated owner/api#74, owner/docs hosted 007-hosted-docs`, or `nothing to delegate` when no line is `own factory` or `hosted job`. It is refused before approval,
when `spec.md` changed after the approval, when gh fails (the message names the repository; issues already created stay
recorded and a rerun finishes the job) and when the `factory` label is missing in that repository (`run setup in owner/x`).
`to build` from spec-review is refused ("run job <id> delegate first") while an own-factory part has no delegation recorded.

The delegation is finished only when the handshake is posted: `job.json` `delegated` (`{ at, handshake_at }`) is written after it and
removed by every new `delegate` run and by `revise-spec`. `to build` is refused ("run job <id> delegate again") without it, and
also when a wait the plan asks of this job (this repository consumes a delegated part) is neither in `repo_wait` nor satisfied
in `repo_waits`, which is recomputed from the plan every time. So a run that failed after some issues were created (a later
create, the handshake), a `revise-spec` followed by a new approval, or a hand-edited `job.json` can never build without the
wait: `delegate` reuses the issues already recorded, writes `repo_wait` (it also writes it after each issue, before the
handshake) and posts the handshake. The search for an issue an earlier run created lists every state (`--state all`): an open one
is recorded, and so is a closed one that a merged pull request closed (a rerun after it merged must not create it again). One
closed without a merge failed, so it is never reused: `delegate` creates a replacement issue. For the same reason a delegation
whose wait failed is marked `failed: true` in `job.json` (it stays as history) and `delegate`, `to build` and the waits ignore it.

The handshake is posted by the account that created the issues. A delegated issue is created with the account configured for
its repository (`related_checkouts[<repo>].account`) and the receiving factory trusts the origin marker only when the handshake
comment has the same author, so the factory posts one `factory:delegated` comment per distinct account (the ambient login for
repositories with no account), each with the issues that account created, and skips an account that already said it. If the
account configured for a related repository cannot read or comment on the main repository, `delegate` refuses with `the account
<account> configured for owner/x cannot comment on owner/main#N: give it access or remove the account` (the issues it already
created stay recorded; fix the access or remove the `account` from `related_checkouts` and run `delegate` again). The token is
never printed.

A delegated part that delegates in turn (a job with `origin`) keeps the waits that came from its own wait markers: `delegate` adds
the waits its plan computes to them instead of replacing them.

A reused issue (`(reuse #N)`) is not a verified part: it already exists with its own job, written by someone else or earlier, and
its origin marker is only in a comment, which the receiving side does not read. The origin job still waits on it through
`repo_wait`.

A plan in which this repository consumes (`<this repo> waits for <provider>`) makes the job wait: `job.json` gets `repo_wait`
(`{ repo, issue, condition: "pr_merged", since, last_activity, state, reason }` per provider issue) and `to build` is refused
with a message that starts with `WAITING` and names the issue. The job keeps its stage and uses no concurrency slot.

#### Hosted jobs

A `built by: hosted job` line is for a related repository whose checkout has no factory. `job <id> delegate` creates one job of
THIS factory for it, next to the issues it creates for the `own factory` lines (the handshake covers the issues only). The
related repository needs a checkout on this machine (`related_checkouts` in `factory/config.local.json`, state `ok` in
`eminzo related`) with no factory: otherwise the command is refused, with nothing created, and says which one.

- **Job.** Its id is `<issue, 3 digits>-hosted-<name>` (`007-hosted-docs`; `-2` if that id is taken). `issue` is the origin issue,
  so labels and comments still land there, and the title is `<origin title> (<name> part)`. `job.json` has
  `hosted = { repo, name, checkout, base, base_branch, origin_job }` and `executed_by` (this repository). It starts at `spec`,
  lane `normal`, with an `intake.md` copied as ACCEPT with the origin's risk and surfaces, and its own port. No spec review:
  the person already approved the plan. Its `issue.md` is the origin's with a script-written line
  `Hosted: this job builds the <name> part (owner/related) of owner/main#N; the repository has no factory`, a `Checks:` line
  (`Checks: <name> has <stack> tests, which the gate runs`, or `Checks: no tests detected in <name>, so there is no automatic
  verification`; written once, when the job is created), and the plan line
  and the `## Contract` of the origin spec as quoted data. The spec writer derives a spec for that repository alone.
- **Worktree.** `<main>/.worktrees/hosted/<name>/<id>`, on `factory/<id>`, created when the job is created: the remote of
  the checkout whose URL is the related repository is found (whatever it is called; none refuses, creating nothing) and recorded
  as `hosted.remote`; then `git -C <checkout> fetch <remote>` and `git worktree add` from `<remote>/<default branch>`. The default
  branch is what `<remote>/HEAD` of the checkout says, else `git remote show <remote>`; neither answering refuses. The sync, the
  push and the check that the branch is pushed use the same remote. An existing branch of that name
  is reused. When the job ends the worktree is removed with `git worktree remove --force` in the checkout, or, if the checkout
  is gone, by deleting the folder and pruning (a warning, never an error). Nothing is deleted unless the path in `job.json` really is `<main>/.worktrees/hosted/<name>/<id>` (after `..` and symlinks are
  resolved); anything else is a warning. A failed creation removes only what that run created: a worktree or job folder that was there
  before stays.
- **Idempotent.** A rerun finds the job by its origin job and name; a lost `delegations` record is written again and nothing is
  created twice. `delegations` gets `{ repo, name, hosted: <job id>, at }`, and `to build` of the origin job is refused until
  every hosted part exists.
- **Base and checks.** Everything that takes "the base" of a job (the gate, selfcheck, the round context, the worker prompt) uses the
  default branch of the related repository for a hosted job. Its gate does not run this repository's `checks.sh`: it generates
  one for the related repository from its files (`stacks.js`, the same detection as `eminzo enable`), writes it to
  `factory/jobs/<id>/checks.sh` on every gate run and runs it in the hosted worktree; the script is part of the check-stamp
  inputs. A repository with no way to run tests (stack `none`) passes the gate with `Verification: none` in `checks.md`
  (`gate_verification: "none"` in `job.json`): there is no automatic verification, and the reviews and the pull request say so.
  The protected tests and the visual check of this repository do not apply, selfcheck finds acceptance criteria with the pattern
  of the stack, and `job <id> base` answers `own` (the base of this repository never decides a hosted gate).
- **Builder.** Its prompt has `Worktree:` (the hosted path), `Base:` and `Base branch:` of the related repository, and
  `Hosted: <name> (owner/related)`: `factory/project.md` describes this repository only, so the builder reads the README and
  manifest of the related one. `FACTORY_ROOT` stays this checkout, where the builder runs `factory/bin/*`. The protect-tests
  hook lets the builder write in the hosted worktree and still denies the related checkout itself.
- **Pull request.** The builder only pushes `factory/<id>` (git credentials; it never runs `gh pr create` for a hosted job). At
  `build > gate` the engine looks for an open PR of that branch in the related repository
  (`gh pr list --repo owner/related --head factory/<id> --state open`, same-repository only) and, if there is none, opens a draft
  one there against the repository's default branch, as the account configured for it in `related_checkouts`. The body says
  `Part of owner/main#N` (never `Closes`: the issue is in another repository) and carries the factory record; when the
  repository has no detected test stack it also says `No automatic verification: this repository has no detected test stack.`
  `job.pr` is that number. A branch that is not on origin refuses `build > gate`, writing nothing. From then on every pull
  request call of the job (state, review comments, the record, `needs-human`, the merge) goes to the related repository with
  `--repo` and that account; the issue comments and labels still go to the origin issue of this repository.
- **Review and approval.** The reviewers and the approver read the change with `git -C <worktree> diff <base>...factory/<job-id>`
  (valid for every job), and their roles say that for a `Hosted:` job `factory/project.md` and `factory/review.md` describe this
  repository only, so they read the README and manifest of the hosted worktree. `eminzo approve` runs git in the hosted worktree
  against the related default branch and the head it records is read there; this repository's protected tests and its engine and
  denied paths do not apply to the related repository's files, but a changed dependency manifest or lockfile and a changed CI or
  workflow file (`.github/`, `.gitlab-ci.yml`, `Jenkinsfile` ...) still need a person (a changed runtime dependency still escalates,
  and the scope of the spec still decides). The builder of a hosted job only pushes: its role says never to run `gh pr create`. The spec
  writer writes a single-repository spec from the `Hosted:` line, the plan line and the contract.
- **Smaller rules.** The comment posted on the origin issue when a hosted PR is closed without merging names the PR as
  `owner/docs#N`. `factory:needs-human` on the origin issue is shared by the origin job and its hosted parts: it is removed only
  when none of them is still in `needs-human`. `job <id> overlap` compares the files of the `## Design` only between jobs of the
  same repository (the main one, or the same hosted repository). Git's messages about a hosted operation lose their control
  characters. The checks of a hosted job run without `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `ANTHROPIC_API_KEY`,
  `OPENAI_API_KEY`, the Discord webhook or any `FACTORY_*` variable but `FACTORY_ROOT`, as the base check does: they run another
  repository's code.
- **Merge.** A hosted job is never auto-merged, whatever `auto_merge` says. `approve > merging` syncs in the hosted worktree
  (`git fetch origin`, merge of the related default branch, push of `factory/<id>`), reuses the round's gate when the sync
  brought nothing or runs the gate again, marks the PR ready, comments on it (`awaiting-merge-hosted`) and parks the job at
  `awaiting-merge` with the note `waiting for a person to merge PR #N in owner/related`. Someone merges it in the related
  repository; the next `job <id> to merged` sees it and removes the worktree. A failed post-sync gate goes to `needs-human`
  with the plain sentence: this repository's base check does not apply. `job lessons` skips the lessons of hosted jobs: they
  describe another repository than the `factory/project.md` they would be written into.

- **Plan rule.** An `own factory` part cannot wait for a `hosted job` part: its factory cannot read this one's hosted job, so the wait
  would not be enforced, and `to build` / `to spec-review` refuse the plan ("api is built by its own factory and cannot wait for
  docs, which a hosted job builds ... Use hosted job for api or drop the wait"). The spec writer's role says the same.
- **Waiting for a hosted job.** A hosted part has no issue, so a plan wait on it (`shop waits for docs: pr_merged`, `docs` being
  hosted) is a `repo_wait` entry with `job` instead of `issue`: `{ repo: 'owner/docs', job: '007-hosted-docs', condition: 'pr_merged',
  since, state }`. `delegate` records it on the origin job (so `to build` is refused until it is satisfied, and a lost one is
  restored by running `delegate` again), and `job <id> wait` checks it LOCALLY from the hosted job's `job.json`, with no gh call:
  stage `merged` satisfies it, `rejected` fails it (the same needs-human path as any failed wait; the delegation is marked failed
  and a redone plan creates a new hosted job, `<id>-2`), anything else keeps waiting. The three days of silence apply only while
  the hosted job is parked in `awaiting-merge`, measured from the `updatedAt` of its pull request in the related repository (a
  merged pull request whose job is not yet marked merged is not silent: the next run finishes it). A hosted consumer waits for
  its own providers the same way (an issue of another repository as usual, or a hosted job by `job`), and a hosted part that
  fails a wait parks in `needs-human` with `origin-replans`: the only exit is `to rejected`, which never closes the origin issue.

- **Running them.** After `approve-spec`, `delegate` creates the hosted jobs next to the issues, and `/eminzo-factory run` advances
  them like any other job: they count against `concurrency` while they are active, and a hosted job parked in `awaiting-merge`
  uses no slot until a person merges its pull request in the related repository (the orchestrator says which one). Both skill
  copies (Claude and Codex) say so.
- **Index and views.** In the local job index a hosted job has `repository_id` = the related repository and
  `executed_by_repository_id` = this one, belongs to the task of its origin job (`cross_repo_task`), and a job waiting for it has
  a `job_wait` row with `waits_for_job_id`. `product_jobs` lists it under the related repository, and `list_jobs`/`job_detail`
  add `executed_by` and `hosted: { repo, name }` to it (never the checkout or the worktree). A wait on a hosted job shows as
  `owner/docs hosted job <id>` and has no `issue`.

#### The receiving side

When `job new <n>` creates a job from an issue whose body has `<!-- factory:origin owner/main#N -->`, it does not trust the marker
(anyone can paste one). It verifies three things, and a failure of any of them gives an ordinary job, never a refusal:

1. the issue's author is an OWNER, MEMBER or COLLABORATOR of this repository (`gh api repos/<this repo>/issues/<n> --jq
   .author_association`; `gh issue view --json` has no such field);
2. `owner/main` is in this repository's `related_repos`;
3. the origin issue (`gh issue view N --repo owner/main --json comments`, as the account configured for that repository) has a
   comment with `<!-- factory:delegated <this repo>#<this issue> -->` written by the same login that wrote this issue.

Verified: `job.json` gets `origin` (`{ repo, issue, verified_at }`), `issue.md` gets a line written by the script, before the
quoted text and next to `Lane request:` and `Base fix:`: `Origin: owner/main#N (verified; this issue is one part of a cross-repo task)`
(it comes from `job.json`, so a rewrite of `issue.md` after needs-info keeps it), and the `<!-- factory:wait owner/x#M pr_merged -->`
markers (valid `owner/name`, issue number above zero) become `repo_wait`. The roles read that line as: build only this repository's
part, the contract is in the issue. Not verified: a normal job whose `note` and `issue.md` say `Origin marker not verified: <reason>`.
An `Origin:` line typed in the issue or its title stays inside the quoted text and means nothing.

A wait marker is as forgeable as the origin marker, so only a marker that names the origin repository or one of this
repository's `related_repos` becomes a wait. The others are ignored and listed: `job.json` `origin_ignored_waits`, `note`
(`ignored wait markers (not the origin or a related repository): ...`) and a script-written line under `Origin:` in `issue.md`.

A verified part (or any job with a `repo_wait`) is never routed to lane xs: intake forces the normal lane and says why (`lane_reason`), because xs skips the spec and the wait. `intake` to `build` also refuses with `WAITING` while a wait is pending.

#### Waiting for a provider

`job <id> wait` checks every entry of `repo_wait` with `gh issue view <n> --repo owner/x --json state,stateReason,updatedAt,closedByPullRequestsReferences`
(and `gh pr view <n> --json state,mergedAt,updatedAt,baseRefName` for each referenced pull request, to see that it is merged). Only a
referenced pull request that belongs to that repository counts (its url or repository is compared, in any case; a reference to
another repository is skipped before any `gh pr view`), and a merge counts only when its base branch is the repository's default
branch (`gh repo view owner/x --json defaultBranchRef`, read once per `wait` run). When gh cannot reach GitHub the entry gets
`unreachable_since` (kept until the next success, then removed) and the job keeps waiting; once that is older than the same limit
as a silent provider (3 days, `EMINZO_WAIT_STALE_MS`) the wait fails with `could not reach GitHub for 3 days`. It prints one of:

- `ready`: every provider issue was closed by a merged pull request (or a referenced pull request is merged). The wait moves to
  `repo_waits` (the newest 20 are kept) and the job goes on: an approved origin job at spec-review runs `to build`.
- `waiting: waits for owner/x#74`: nothing to do. `job.json` `note` says the same and the job keeps its stage (its card stays in
  its lane) and uses no concurrency slot. If gh cannot be reached the job keeps waiting and the line says it could not check.
- `needs-human: ...`: the provider issue was closed without a merged pull request, or neither it nor its pull requests had
  any activity for 3 days, counted from the latest of their last activity and the start of the wait, so a silent issue re-recorded by a redone plan gets a full window (`EMINZO_WAIT_STALE_MS` changes the limit, for tests). The job is parked in needs-human, the origin
  issue gets the usual comment and label, and **the only way forward is redoing the plan**: `to spec` (`needs_human_options`
  is `["redo-plan"]`; `to build`, `to intake` and `to merged` are refused, `to rejected` keeps its own rule). `to spec` ends
  the waits, drops the approval and the `delegated` mark and keeps `delegations` as history: the new plan approves again and
  `delegate` runs again, which creates a replacement for the issue that failed (that delegation is marked `failed: true`) and
  waits on it, while the issues that did not fail are reused.

  A **delegated part** (a job with `origin`) does not own the plan: when its wait fails it is parked with `needs_human_options`
  `["origin-replans"]`, the note says which provider failed and that the plan is redone in `owner/main#N`, and the only exit is
  `to rejected` (it closes the part, with no PR needed: the factory first comments on the part's issue with a note and closes it as
  not planned, so the wait of the origin fails at its next check; a plan redone in the origin creates a new delegated issue). `to spec`, `to
  build`, `to intake` and `to merged` are refused naming that rule. The origin job keeps `redo-plan`. `to intake` from needs-human
  ends the waits only on the redo-plan path; a needs-human for any other reason keeps the wait that is still pending.

An origin job waits at spec-review, so `spec-review` can now go to needs-human through this dedicated path only (it is a
parked stage, not an escalatable one: `to needs-human --note` is still refused there), and `needs-human` goes back to `spec`
for a job parked from spec-review.

Calls to a related repository take at most 30 seconds (`EMINZO_GH_TIMEOUT_MS`). If you work with a different gh account for
that repository, set `"account": "<gh user>"` in its `related_checkouts` entry of `factory/config.local.json`: the factory
reads that account's token with `gh auth token --user <account>` and gives it to `gh` as `GH_TOKEN` for those calls only. It
never stores, prints or logs the token.

### Run mode and issue claims

Several developers can run the factory on one shared repo; each one processes only the
issues they chose. `run_mode` in `factory/config.json` decides what `run` does:

- `own` (the default when `run_mode` is missing): `run` takes no new issue. It runs the PR
  checks and advances the jobs already in your `factory/jobs/`. A new issue enters only through
  `issue <n>`, `add <feature>` (Claude: `<feature>`) or `xs <request>`.
- `queue`: `run` also lists every open `factory` issue and starts a job for each, as before.

Any other value is refused (`factory/bin/job run-mode` prints the resolved mode). When upgrading,
set `"run_mode": "queue"` if you relied on `run` picking up new issues.

`factory/config.local.json` may set `"run_mode": "own"`. With team `queue`, that stops `run` from
taking the queue on your machine only. A local `"queue"` is refused: it would make your `run` claim
every open `factory` issue and take work from teammates who pick issues by hand. `job run-mode`
reads the team and local files together.

`factory/bin/job new <n>` claims the issue when it creates the job (never for an existing
local job): it assigns the issue to the authenticated `gh` user with
`gh issue edit <n> --add-assignee @me`, and refuses with `#<n> is assigned to <login>` when
someone else is assigned, or `#<n> already has branch factory/<id> on <remote>` when that
branch exists on the remote of `base`. If a check or the assignment fails (for example, no
permission to assign), no job is created. This narrows, but does not remove, the race between
clones: there is no cross-clone lock. The same rules apply to Claude and Codex.

`/eminzo-factory run` ends with `factory/bin/job summary`: each job's issue, stage, cost and
time, and a total.

In Codex, invoke the repository skill with `$eminzo-factory`:

```text
$eminzo-factory run
$eminzo-factory issue 12
$eminzo-factory add a slugify utility
$eminzo-factory rework 12
$eminzo-factory approve-spec 12
$eminzo-factory revise-spec 12 split AC-2 in two
```
