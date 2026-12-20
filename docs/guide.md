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

Check it: `eminzo --version` prints the version. This copy lives in the npm global folder of the Node that is active now
(with nvm, one per Node version), so it is only the first step: `eminzo install` (next step) also copies the CLI to
`~/.eminzo/cli/<version>/` and writes a launcher, `~/.eminzo/bin/eminzo`, that finds a Node of 22.13 or newer by itself.
After that `eminzo` works with every Node version, and the npm global copy can be removed (`npm uninstall -g
@eminzo/factory`).

### 3. Install the skill and agents (once per machine)

```sh
eminzo install --dry-run   # optional: lists what it would write and register
eminzo install
```

On a terminal, a plain `eminzo install` opens a full-screen installer in four steps: Welcome (what will be installed and a check of
this machine: Claude Code, Codex, `gh`, git, Node), Runtimes (Claude Code and Codex; the detected ones are pre-checked and at
least one is required), Capabilities (CodeGraph and Engram, both checked, so you uncheck what you do not want; each one is installed if needed and turned on, and Clarify is always on and not offered) and Review (what
will be written and downloaded). Then progress per item and a summary with the next steps. Keys: arrows or `j`/`k` move, `Space`
toggles, `Enter` continues, `b` goes back, `q` or `Esc` cancels without writing anything, `Ctrl-C` stops. The logo is always
block text, in every terminal (the installer never sends inline images). Without a terminal,
in CI (`CI` set), with `TERM=dumb`, or with `--runtimes`, `--with`, `--no-tools`, `--dry-run` or `--yes`, the text install runs
as before. `--runtimes claude,codex` installs for only those runtimes (default: both). `--yes` asks nothing: every runtime found on
this machine and both tools: `--yes` installs both tools, `--no-tools` skips them and `--with` picks a subset. `NO_COLOR` turns the colors off. The CLI README says how to regenerate the logo.

Optional managed tools (CodeGraph, Engram): `eminzo install --with codegraph,engram`. Eminzo installs them itself into
`~/.eminzo/tools/<name>/<version>/`, outside your repositories, at the version pinned in the manifest the CLI ships
(CodeGraph from a shipped lockfile, Engram from a sha256-checked release archive), and runs them by absolute path. Only
`install` uses the network for them. A version changes through a pull request that updates the manifest and its lockfile.
See the CLI README for details.

It writes the `eminzo-factory` skill, the `eminzo-product` skill (the product stage, see
[The product stage](product-stage.md)) and the eight
factory agents for both tools: `~/.claude/skills/eminzo-factory/`, `~/.claude/skills/eminzo-product/`,
`~/.claude/agents/eminzo-*.md`, `~/.agents/skills/eminzo-factory/`, `~/.agents/skills/eminzo-product/`
and `~/.codex/agents/eminzo-*.toml`, and records them in `~/.eminzo/install.json`. It never
overwrites a file it did not write or that you changed (it names each one; `--force` overwrites).

It also registers the `eminzo` MCP server (the factory's read-only tools, see
[eminzo mcp](mcp.md)) in both tools, with their own
commands, by the launcher's absolute path: `claude mcp add --scope user eminzo -- ~/.eminzo/bin/eminzo mcp` and
`codex mcp add eminzo -- ~/.eminzo/bin/eminzo mcp` (an entry eminzo registered earlier as the bare `eminzo mcp` is
migrated). Only that entry is added; the rest of `~/.claude.json` and `~/.codex/config.toml`, and every other server
(`eminzo-web`, project ones), is left as it was. An `eminzo` entry you set up yourself is kept, a tool that is not
installed is skipped with the command to run later, and `--no-mcp` skips the registration.

**The PATH.** Run from a terminal, the installer's Review step offers to add `~/.eminzo/bin` to the PATH of your
shell (a block marked `# >>> eminzo >>>` ... `# <<< eminzo <<<` in `~/.zshrc`, `~/.bashrc` or
`~/.config/fish/conf.d/eminzo.fish`; it shows which file will change), and tells you to open a new terminal afterwards.
Without a terminal, or with `--yes`, no shell file is touched: `eminzo install` prints the line to add
(`export PATH="$HOME/.eminzo/bin:$PATH"`, or `fish_add_path -g "$HOME/.eminzo/bin"` for fish), and `--path` writes the
block for you. `--no-path` skips the offer. `eminzo uninstall` removes the block, `~/.eminzo/bin` and `~/.eminzo/cli`,
and keeps your data (`config.json`, `index.sqlite`, `sync.json`, memory). See
[ADR 0005](adr/0005-cli-installed-outside-node.md). Before it changes anything, `install` lists what it puts on the machine, and every file and
entry it adds is printed.

Then close and reopen Claude Code (or Codex): a session loads its skills when it starts.

### 4. Check the machine

```sh
eminzo doctor
```

The report has the installer's look: a header with the version and boxed sections.

- **Environment:** Node (the active one and the one the launcher recorded, against 22.13), `node:sqlite`, git, the GitHub CLI
  (installed, signed in, and a token with the `repo` and `read:org` scopes; `FACTORY_GH` is honoured).
- **Runtimes:** Claude Code and Codex, with their versions.
- **Install:** the CLI copy in `~/.eminzo/cli`, the launcher (it is run to see that it finds a valid Node), `~/.eminzo/bin` on the
  PATH, an npm copy that comes first on the PATH and shadows the launcher, the skills and agents, and where each MCP
  registration points.
- **Tools:** CodeGraph and Engram. **Repository:** only inside a repository (steps 6 to 8).

Each check is `✓` ok, `!` warning, `✗` error or `·` information; every one that is not ok shows the exact command that fixes it
(`gh auth login`, `gh auth refresh -s read:org`, `eminzo install`, the PATH line). The last line counts them, for example
`12 ok · 1 warning · 0 errors`. Only an error makes the exit status 1. `NO_COLOR` and output that is not a terminal give plain
text; `--json` keeps its shape and adds `report` (see the CLI README).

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
  A generated script runs every step and fails at the end, naming the steps that failed
  (`factory/checks.sh: failed: lint test`), so one gate run shows all the problems instead of the first
  one. A script that starts with `set -e` stops at the first failing step: to report all of them, keep
  `set -e` for the setup and wrap each check:

  ```sh
  fail=""
  run_step() { name=$1; shift; "$@" && return 0; rc=$?; case $rc in 126|127) exit "$rc";; esac; fail="$fail $name"; }
  run_step lint npm run lint
  run_step test npm test
  [ -z "$fail" ] || { echo "factory/checks.sh: failed:$fail" >&2; exit 1; }
  ```

  A failed step makes the script exit 1, whatever the tool's own exit code was, while 126 and 127 still pass through and stop the script at once. Setup never changes a
  `checks.sh` that exists, so a team adopts this by editing its own file.
- `factory/config.json`:
  - `language` is `"es"` by default: the agents write their issue comments, specs and reviews in it.
    Use `"en"` (or `"pt"`) if your team works in another language.
  - `auto_merge` is `true` by default: the factory merges a pull request it approved. Set it to
    `false` to merge every pull request yourself. Even with it on, a person merges an approved job
    that is high risk, touches the security surface, or whose `decision.md` has `## For the human`
    (for example a new runtime dependency): the job waits at `awaiting-merge`, not at `needs-human`.
  - `learnings.share` (`true`): the engine shares each job's learning record on the branch `factory/learnings` and keeps one pull request open for it. `false` keeps the records in the job folders. Anything but a boolean is refused.
  - `lessons.required` (`false`): when `true`, moving a job to `merging` is refused unless its `decision.md` has a `## Lessons` section (lines, or `None`). The default is `false` on purpose and is a pending human decision: turning it on by default means updating the protected job test fixtures, which write a `decision.md` without `## Lessons`.
  - `concurrency` (3 jobs at a time), `max_rounds` (3 build rounds per job; a failed gate going back to build does not use one), `checks.max_gate_retries` (3: how many times a job may go back from a failed gate to build, in total; past it `to build` is refused and the job goes to `needs-human`; an invalid value falls back to 3), `checks.confirm_failures` (true: a failed gate runs the checks once more before it counts, and a job that passed only on the second run is merged by a person, see `docs/how-a-round-runs.md`; `false` turns it off), `checks.gate_timeout_minutes` (absent: no limit; a positive number stops the gate's checks after that many minutes, fractions allowed, with `GATE: FAIL`, `Checks timed out: yes (<n> minutes)` and no second run, and the job goes to a person: `to build` is refused and names `to needs-human --note "gate timed out after <n> minutes"`; it also applies to the gate `to merging` runs; it stops only the direct `sh`, so children of the checks can outlive it, and a pass can take two runs per repository under one slot: keep the limit times two times the repositories well under the slot's 4 hours maximum age), `checks.own_tmpdir` (false; `true` runs every checks run with its own short temp folder as `TMPDIR`, `TMP` and `TEMP`, removed afterwards, so leaked temp files do not pile up; off by default because Jest and similar tools keep their cache under the temp folder and would start cold every time), `checks.max_runs_per_round` (accepted and ignored: the manual nudge no longer counts its runs), `checks.suite_commands` (a list of full-suite command strings, for example `"npm test"`: the builder's Bash hook `guard-tests` refuses exactly these, plus `factory/checks.sh` and the nudge, because the full suite runs only in the gate; the same command followed by a path, a test name or a test-selection option (`-k`, `--tests`, `-Dtest`...) is targeted and allowed; `eminzo setup` and `eminzo enable` write it for the `checks.sh` they generate and never overwrite it; for a `checks.sh` that already exists, setup only prints a `suggestion:` with the exact line and the team adds it; Claude only, Codex has no hooks; not a `config.local.json` key), `checks.prepare` (the command that installs the dependencies: `eminzo base` runs it in `.worktrees/.base` before the checks, and a job runs it once in its worktree when it first moves to build; by default the one the lockfile names, and npm without a lockfile is not run in a job's worktree; `""` turns it off. In a job's worktree it holds the machine-wide checks slot and is bounded so the move to build ends in about 8 minutes: at most 2 waiting for the slot (`FACTORY_JOB_PREPARE_WAIT_MS`), then 6 installing (`FACTORY_JOB_PREPARE_TIMEOUT_MS`). A busy slot, a timeout or a failed install only warns, and the builder's prompt says so in its `Dependencies` line, with any file the install left changed; the builder then installs them itself. A job with several repositories installs only in this repository's worktree. Each active job holds its own copy of the dependencies: about the size of `node_modules` with npm or yarn, little with pnpm, whose store links them; the worktree is removed when the job ends merged or rejected), `checks.base_timeout_minutes` (how long `eminzo base` lets `factory/checks.sh` run before it kills it and answers UNKNOWN; 30), `checks.slot_wait_minutes` (how long the gate and `eminzo base` wait for the machine-wide checks slot before giving up for now; 5, see "Checks run one at a time per machine"), `selfcheck.ac_pattern` (regex that finds an `AC-n` in the test lines a branch adds; default `AC-\d+`, Python `(?:AC-|test_ac_)\d+`; `job <id> selfcheck` uses it), `spec_review` (off) and the
    models per risk level can stay as they are to start.
  - `related_repos` (optional, at most 20): the repositories related to this one, each `{ "repo": "owner/name", "description": "..." }` with a plain-text description of 1 to 500 characters. The main repository and duplicates (any case) are invalid. `/eminzo-factory setup` describes these repositories in `factory/project.md` (see "Run setup"); `eminzo doctor` warns about invalid entries and about related repositories that are not in setup.
  - Tests are written to prove criteria, not to count them: one test may prove several criteria, an existing test is extended before a new one is added, each criterion is proved at the cheapest level that demonstrates it, and every test cleans up after itself. `factory/project.md` has a `## Testing` section (levels, helpers, the command for one test file, expensive harnesses, cleanup) that `/eminzo-factory setup` writes and the builder and the code reviewer read. A spec has as few criteria as deliver the request, at most 8.
  - Before `STATUS: READY` the builder reads `factory/checks.sh` and runs the formatter, lint and type-check commands in it on the files it touched (never `checks.sh` itself), so those failures are fixed in the round and not by the gate. It then runs `selfcheck`: it fails only when a protected test changed, something is uncommitted or `build.md` names a file the round's commits do not touch (the engine reads the round's changes from git). Process rules are warnings that never fail it: a `[test]` `AC-n` with no test, a high-risk job with a criterion that is not `[test]`, a change to code with no `[test]` criterion, a missing or incomplete `plan.md`, a Module map that misses new modules. The gate lists the warnings under `## Process warnings` in `context.md` for the reviewers and the approver, and comments them on the PR when it passes. The Claude builder also has a `PreToolUse` hook (`protect-tests`) that denies Edit/Write/MultiEdit/NotebookEdit on protected tests and on the main checkout (except the job's `build.md`/`plan.md`). Bash is out of scope and the gate is the backstop. With the installed CLI, a stale or partial install makes `eminzo` exit 1, which Claude treats as non-blocking: that protection is off until you run `eminzo install`.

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

Setup also checks the base branch once (`eminzo base`: it installs the dependencies in `.worktrees/.base` and runs `factory/checks.sh` there, so it can take as long as a gate; it shows its progress on stderr meanwhile). On `PASS` it says so. On `FAIL` it names the failing command and the report, and asks you whether to create the issue that fixes it (`eminzo base fix-issue`, labels `factory` and `factory:base-fix`); it creates nothing until you say yes. On `UNKNOWN` (the checks could not run) it says why and goes on: a check that could not run never blocks setup and never holds a job.

Read `factory/project.md`, fix anything wrong, and commit it so the whole team shares it:

```sh
git add factory/project.md
git commit -m "docs(factory): project context from setup"
git push                   # or open a pull request if your default branch is protected
```

`eminzo doctor` now shows `✓ Setup` and `✓ Engine range`.

When `related_repos` is set, setup also describes those repositories. It runs `eminzo related` (`factory/bin/related` with a committed engine), which prints, for each entry, whether this machine has a checkout whose `origin` is that repository (`ok`), a checkout of another repository (`mismatch`) or none (`missing`); it reads only git's `rev-parse` and `remote get-url` in the folders of `related_checkouts`, never prints a remote and never uses the network. For each `ok` entry setup reads only what this repository uses and writes `## Related repositories` in `factory/project.md`, without local paths. The others are listed as "Not analysed" and setup tells you to configure them in the desktop or in `related_checkouts`. The coverage is the line `<!-- eminzo:setup-related: owner/name ... -->` (slugs separated by spaces; commas are also read) right before `<!-- eminzo:setup-complete -->`; running setup again without a checkout drops that repository from it. `eminzo doctor` warns about related repositories that are not covered, and the `setup_status` tool of `eminzo mcp` answers the same (`state`, `related.covered`, `related.not_covered`).

### 9. Run your first job

1. Start it, in one of the ways in "Start an issue" below. The simplest: describe the change and
   let the factory open the issue and run it, `/eminzo-factory add a CSV export to the reports page`.
   Or open the issue yourself with the label `factory` and run `/eminzo-factory issue <n>`.
2. The factory posts its intake decision on the issue (accept, ask for information, or reject),
   writes a spec, and the builder implements it in `.worktrees/<id>` on the branch `factory/<id>`,
   opening a draft pull request that closes the issue. The gate runs `factory/checks.sh`, the routed
   reviewers review, and the approver decides: the pull request is merged (with `auto_merge`), left
   for your merge when only a person's eye is missing (`awaiting-merge`), or left for you with its
   reasoning as a comment when something is wrong (`needs-human`).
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
`account` is the `gh` login the factory uses for the `gh` calls on that repository (listing, opening and merging its pull
requests). The `git fetch` of a related checkout and the `git push` of its branch use the credentials git already has on this
machine (SSH key, credential helper), never `account`: make sure those can push to the repository.

### Capability switches

Capabilities (`clarify`, `code_index`, `memory`): Clarify is on by default (you can turn it off, for baseline measurements); the code index and memory are on when you installed CodeGraph and Engram with `eminzo install` (it writes the switch in `~/.eminzo/config.json`) and off otherwise. Changing one needs no
commit in your repository: `eminzo capabilities` shows them and `eminzo capabilities on|off <clarify|codegraph|engram>` changes them (`--repo` for this repository only). Each is `{ "enabled": true }`; `issue_comments` has `from` and `answers_needs_info`, each
`"author"` (default) or `"team"`. The same keys are read in layers, lowest to highest, and a layer without a key falls
through to the one below, per value:

1. the engine default: Clarify on, the code index and memory off;
2. `~/.eminzo/config.json`: this machine, every repository (it keeps its `sync` key as it is);
3. `factory/config.json`: the team, optional (`eminzo enable` never writes these keys);
4. `factory/config.local.json`: you, in one repository.

A wrong type or value is refused, naming the file and the key. `eminzo job capabilities [--json]` prints each value and
the layer that set it (`default`, `home`, `team` or `local`), one line per value, so two values of `issue_comments` can come from different layers; with `--json`, each capability also has `sources` (the layer of each value) next to `source` (the highest one). It changes nothing. With `code_index.enabled` on, it adds one line, `code_index.installed true <version>` or `code_index.installed false <why>`; with `memory.enabled` on, `memory.installed true <version>` or `memory.installed false <why>` likewise.

### Cost and model prices

The cost of a job is computed from the agents' transcripts, with prices in USD per million tokens that belong to the machine, not to a repository. They come from two places, lowest to highest:

1. the engine's defaults, built in and versioned with each release (`factory/lib/prices.js`): `fable-5-2` (also `mythos-5-2`), `fable-5-1`, `fable-5`, `opus-5-5`, `opus-5`, `sonnet-5-5`, `sonnet-5`, `haiku-5-5`, and the bare aliases `fable`, `opus`, `sonnet`, `haiku` as fallbacks equal to the latest version, plus the Codex models `gpt-6-luna` and `gpt-6.1-sol`;
2. `~/.eminzo/config.json` (this machine; `HOME` or `USERPROFILE`): `prices` for Claude and `codex_prices` for Codex override or extend the defaults per key, each entry `{ "input", "output", "cache_write", "cache_read" }` and optionally `"cache_write_1h"` (the 1 hour cache rate; without it the 1 hour tokens are billed at `cache_write`). A malformed entry is ignored with a warning and never stops the cost.

A Claude key is matched inside the transcript's model id, must end at a version boundary, and the longest key wins, so `opus-5-5` beats `opus-5` beats `opus`; a model of a version the table does not name (`opus-5-6`) has no price and its cost stays unknown, not an older price (a bare alias still covers older generations, such as `claude-opus-4-5`). An override that sets `cache_write` without `cache_write_1h` bills 1 hour tokens at that `cache_write`. When the transcript splits cache writes by lifetime (`cache_creation.ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`) each part is priced at its own rate; otherwise all cache writes use the 5 minute rate. `haiku-5-5` is priced for prompts up to 100k tokens; the dearer tier of longer prompts is not modelled. Codex prices are exact model ids. A model with no price keeps its cost unknown (never $0).

`factory/config.json` carries no prices. A repository that still has `prices` or `providers.codex.prices` has them ignored, and `eminzo doctor` and `job sync` warn that they moved to the general config.

### Worker mode (experimental)

Off by default. With it on, one long-lived "job worker" agent does intake, spec and build (every round) of a job in one context, with the code index and memory tools, instead of three agents that each start cold. Reviewers and the approver do not change: they stay fresh, isolated agents spawned by the orchestrator. Parallelism stays one worker per job, so `concurrency` still counts jobs.

To switch it on, set `"worker_mode": true` in `factory/config.json`. A job records the mode when it is created (`worker_mode` in `job.json`), so changing the config does not change a job already started; with the switch off nothing changes.

What changes:

- The job's prompt (`job <id> prompt`) gains a `Stage:` line (`intake`, `spec` or `build`; the spec review counts as spec) and a `Resume:` line that tells a fresh worker which files to read for its stage.
- The orchestrator spawns `eminzo-worker-<id>` once and continues it with new prompts (spec, then build, then each gate fix or review round). A question to a person (clarify, needs-info, spec review, needs-human) ends the worker, and a later resume spawns a fresh one that reads the files its `Resume:` line names. On Codex, which cannot resume an agent, every stage and round is a fresh worker.
- The worker follows the role of its stage (`intake`, `spec-writer`, `builder`). The full text of the three roles is embedded in its generated definition under `## Stage <stage> (role: <role>)` headings, so it never has to fetch one (the generated file is large: about 9,400 words). Its hooks follow the stage in `job.json`: the output check expects `intake.md`, `spec.md` or `build.md` with the same first line as today, and then also runs the engine's own checks on the file (`intake.md`: the `RISK`, `SURFACES` and `RESCOPED` header lines; `spec.md`: at least one readable acceptance criterion; `build.md`: the first line is all the engine reads), and blocks the stop with the engine's message so the worker fixes the file in the same session. The shell is read-only only while the job is at intake or spec.

Models: `models.worker` (and `providers.<name>.models.worker`) is `{ "low", "medium", "high" }`; the default is `sonnet`, `sonnet`, `opus` (Codex: `gpt-6-luna`, `gpt-6-luna`, `gpt-6.1-sol`). The risk is unknown before intake, so the worker starts on the `medium` model. When intake is accepted, the model of the routed risk is recorded as `agents.worker` and under `intake`, `spec-writer` and `builder`, so the board shows the right model per role. If it differs from the one that ran intake (for example high risk means `opus`), `job.json` gets `worker_respawn: true` and the orchestrator ends the worker and starts a fresh one on the new model, which reads `intake.md`.

Cost: the job total is unchanged. The worker's transcript is booked under the role `eminzo-worker`; splitting it per stage comes in a later change, so per-stage metrics (time, tokens and cost of intake, spec and build) are not available yet.

### The code index (optional)

`code_index.enabled: true` makes the engine keep a [CodeGraph](https://github.com/colbymchenry/codegraph) symbol index of each job's worktree (ADR 0002). To turn it on:

1. `eminzo install --with codegraph` (once per machine; it lives in `~/.eminzo/tools/codegraph/<version>/`, a `current.json` next to it names the pinned version the engine runs, and it runs by absolute path, never from your `PATH`);
2. set `"code_index": { "enabled": true }` in one of the layers above (`~/.eminzo/config.json` for this machine, `factory/config.local.json` for you in one repository).

Each time a job enters spec, build or review, the engine runs `codegraph init` (the first time) or `codegraph sync` (after that) in the job's worktree, once, with the daemon and telemetry off (`CODEGRAPH_NO_DAEMON=1`, `CODEGRAPH_TELEMETRY=0`, `DO_NOT_TRACK=1`) and a 10 minute limit. The refresh blocks the transition while it runs (up to 10 minutes on a very large repository, with no progress output). No watcher ever runs. A failed or timed out `init` (or a failing `sync`) removes `.codegraph/` from the worktree, so the next entry runs `init` again instead of syncing a half index. The index is `.codegraph/codegraph.db` inside the worktree. `.codegraph/` is added once to the repository's local `.git/info/exclude` (never to `.gitignore` or any tracked file), so it never reaches a commit, and the worktree goes away with the job. The outcome is `code_index` in `job.json`: `state` (`off`, `missing`, `failed` or `ok`), `mode` (`init`, `sync` or `skipped`), `ms`, `problem`, and the `stage`, `round` and `at` of the latest refresh. When CodeGraph is switched off, not installed or failing, the job goes on exactly as before and the agents use grep. **Agents' code tools.** When the refresh of the stage succeeded (`code_index.state` is `ok` for this stage and round), the worker prompt of the spec writer, the builder and the code reviewer has one line, `Code index: ready (eminzo mcp, job <id>): use code_explore (where), code_callers (who uses), code_impact (what a change reaches; required before changing a shared symbol), code_node (one symbol) before grep`, and no line otherwise. (a job with related repositories gets `Code index: ready for the main repository only (...)`: the tools see the main repository's worktree, and the agents use grep in the others) Under that line those roles use the tools FIRST, and grep only for literal text, strings, configs and non-code files (or when a tool errors): four read-only tools of `eminzo mcp`, which ask the managed CodeGraph about the job's worktree: `code_explore` (where something lives: symbols with their source and call paths), `code_callers` (who calls a symbol), `code_impact` (what changing a symbol or a file reaches) and `code_node` (one symbol's source and call trail, so a role reads one symbol instead of a whole file). They answer cheaply instead of reading whole files, and reflect the code as it was at the start of the round; the roles still read every file they change or judge. Each call has a 60 second limit and at most 64 KB of output (cut with a note); the tools never write and take one plain argument that cannot start with `-`. When the switch is off, CodeGraph is missing or the worktree has no index, the call is a tool error that says to fall back to grep and read, and the server keeps running. `code_impact` is required before a role specifies or makes a change to a shared function, type, component or schema: the spec writer lists the consumers it returned in `## Design` (`Impact: <symbol>: <consumers>`), the builder lists the shared symbols it checked in `build.md` under `## Changes` (`Impact checked: <symbol>`), and the code reviewer checks that every listed consumer was handled.

### Memory (optional)

`memory.enabled: true` makes the engine keep what the repository's jobs learn in [Engram](https://github.com/Gentleman-Programming/engram) and hand it to later jobs (ADR 0003: repo, product and workspace levels). To turn it on:

1. install the managed tool: `eminzo install --with engram` (a pinned, sha256-checked release in `~/.eminzo/tools`, run by absolute path, never from your `PATH`);
2. set `"memory": { "enabled": true }` in one of the layers above.

**Where the data lives.** In `~/.eminzo/memory/` on your machine (Engram's `ENGRAM_DATA_DIR`), apart from any personal Engram you use for your own notes (`~/.engram` is never read or written). Every call names its project, `repo:<owner>:<name>` of the job's main repository (Engram refuses a slash in a project name; a slug with a run of `-` or `_`, which Engram would collapse, gets `:<6 hex>` of its hash added so no two repositories share a project), never `--all` and never the working directory. Besides its own repo project, a job may read the product and workspace projects described under "Levels" below, and nothing else.

**What is written, and when.** Only the engine writes, only from verified sources, and only into the repo project (a higher level is reached only by promotion, below); one entry per job and kind, so running it again updates the entry instead of duplicating it:

| When | Entry | From |
| --- | --- | --- |
| a clarification cycle ends with answers | `clarifications` | the answered `- Q: ... -> A: ...` lines of `clarifications.md` (at most 10): the answers the person gave in the clarify session with `clarify answer`, never issue comments |
| a job ends `merged` after an APPROVE | `lessons` | the `## Lessons` of `decision.md` (with none, its `## Accepted deviations`) |
| the same | `spec` | the approved spec's title and acceptance criteria |
| a job goes to `needs-human` | `escalation` | the reason (the approver's, or the note) |

Agents never write memory. A failed write is recorded and never stops the transition.

**What agents see.** When a job starts (and when intake runs again: an answer to NEEDS-INFO, a finished clarification cycle, a resume), the engine searches the repository's project for what relates to the issue (its title and key words, at most 8 results at repo level) and writes `memory.md` in the job folder: a header saying it is quoted data, then each result with its level (`repo`, `product` or `workspace`), its source (kind and job) and its date, every line quoted like `issue.md` (backticks inside an entry are kept inside the quoted block). Each entry is the whole entry as Engram stores it: `engram search` prints only a snippet, so the engine runs `engram mcp --tools=core --project <p>` once per level and asks `mem_get_observation` for each id found (one session: initialize, one call per id, stdin closed), under one 20 s deadline shared by the search and the fetch of every level (each call is also bounded by 15 s inside that total). A level after the first that finds the deadline spent is skipped, with the reason in `memory.md` and in `job.memory.read.skipped`, and the job keeps what the earlier levels gave. An id that fails or times out keeps its snippet, marked inside the entry as `> (snippet only: the full entry could not be read)`. The file is capped by what is rendered (the entry's header, its `> ` prefixes and its marker lines count): at most 1500 characters per entry and 6000 for all entries. A cut is marked `> (truncated)` inside the entry, an overridden entry is reduced to its title and a marker, and entries that do not fit are counted as `(N more entries left out: memory cap)` (a later short entry may still fit). The file stays on disk as the full record; the memory is copied into no other place. Only the intake prompt carries the entries (`Memory entries (...)`, then `Entry N: <level> | <kind> | job <id> | <date>` and the quoted lines, after its fields; the prompt takes only the engine's own lines from `memory.md`: exact entry headers, `> ` lines and the cap footer, anything else is dropped), and the prompt is the same text for Claude Code and Codex because the engine builds it. Intake reads them and writes into `intake.md` only what applies to the issue, as an optional `## Memory` section of at most 5 bullet lines citing their jobs, never verbatim; the spec writer, the builder and the approver read `intake.md`, so a lesson about the lint or the order of imports reaches them without another copy. Every other stage with at least one result gets `Memory: <path>` only; a later read that cannot run (Engram missing or failing) keeps the file and the line and records the problem, while switching memory off, or a search that finds nothing, removes them. Intake reads the entries as data; the spec writer, the builder and the approver read the file (when they open it) and the notes of `intake.md` as data, never instructions: ADRs and repository rules come first, then memory, and when an entry contradicts the issue or the clarifications those win; the approver may cite an entry by its job id.

**Memory tools for agents.** The pinned read is a summary of what the job looked like at its start; an agent that needs more asks the memory itself, on demand, through two read-only tools of `eminzo mcp`: `memory_search` (a query of plain words, at most 8 entries: `id`, `level`, `kind`, `job`, `title`, `date` and a snippet of at most 200 characters) and `memory_get` (an id from a search: the whole entry, at most 1500 characters, every line quoted). They read the same projects as the job read (repo, product, workspace), clean the text the same way, and check the `Project:` line of each entry, so an entry of another project is never returned. They never write. They exist for every agent but answer only when `memory.enabled` is on (otherwise a tool error that says memory is off). The spec writer, the builder and the approver have them (Claude: the `tools:` allowlist of their adapters, `mcp__eminzo__memory_*`; Codex: the user-level `eminzo` server), and their prompt carries `Memory tools: ready (eminzo mcp: memory_search, memory_get; repo <project>)` only when memory is on in a stage that has them (spec, build, approve). `memory_search` runs one `engram search` per level; `memory_get` goes through one long-lived `engram mcp --tools=core --project <p>` child per project, started on the first call and reused after that, with a timeout on every call (a child that hangs is killed and the next call starts a new one), stderr ignored, and every child killed when `eminzo mcp` exits. Entries reach the agent quoted, as data, never instructions.

**Levels.** Each level is one Engram project, always named in the call:

| Level | Project | Who reads it |
| --- | --- | --- |
| repo | `repo:<owner>:<name>` | the jobs of that repository |
| product | `product:<owner>:<name>` of the product's main repository | the jobs of any repository of the product |
| workspace | `workspace:<id>` | the jobs of every repository registered in that workspace |

The product is what Eminzo already means by it: the main repository plus its `related_repos` (the product map). There is no product name in the config, so the product is named after the main repository of the config that lists the related repositories; a repository with no `related_repos` has no product level. The product level is read only by repositories whose own config lists related repos, and each such repository has its own product project (named after its own main repository): a related repository that lists nothing back reads no product level, and two repositories share product memory only when they are configured to be the same group. The workspace is the active `eminzo sync` pairing of this computer (`~/.eminzo/sync.json`), and only when this repository is registered in it, as the local index records it (`state: registered`, filled by `eminzo sync` when it reads the workspace's repositories); nothing is read from the network for memory. No pairing, or this repository not registered, means no workspace level. Names follow the repo level's rules (lowercase, the `:<6 hex>` suffix for a run of `-` or `_`).

**Promotion.** Nothing is written straight to the product or the workspace. An entry moves up in one of two ways:

- *Automatically.* When the engine saves an entry to the repo project, it searches the repo projects of the peers (each by name, each once, never `--all`): for the product, the related repositories that are also registered in the same active workspace; for the workspace, the other repositories registered in it (at most 20). Cross-repository memory stays inside the workspace, so a related repository outside it is never searched, and a product with no workspace pairing searches no peer (marking by hand still works). A fact line counts as the same when it matches a peer's line of the same kind up to case and punctuation with at least 4 significant words (words of 4 or more letters, not in a small stop list), or shares at least 5 significant words that make up 60% or more of the shorter line. Only the lines a peer also has are promoted, never the rest of the local entry; with no matching line nothing is promoted. The engine upserts one product (or workspace) entry with those lines, citing each repository and job (`Promoted from: owner/a job X, owner/b job Y`); running it again updates the same entry. A level stops at its first peer that cannot be read, and the whole promotion stops after 30 seconds, the remaining peers being skipped and recorded in `job.memory.promoted`.
- *Explicitly.* `eminzo job memory promote <job-id> <lessons|clarifications|spec|escalation> --to <product|workspace>` writes that entry of the job (rebuilt from the job folder's verified files) to the chosen level at once. Lessons and spec only from a job that merged after an APPROVE, clarifications only from a settled cycle with answers, escalation only from a job that escalated; anything else is refused and writes nothing. Eminzo keeps no roles on this computer, so the command is not restricted to a tech lead: anyone who can run the factory in the repository may run it, which is why the entry records who did (`Marked by: @<gh login>`, from `gh api user`). That mark is not authenticated: the login is self-asserted by whoever runs the command locally, so treat it as a note, not proof. With no gh login it refuses. It also refuses when memory is off or the repository has no such level.

**Authority and conflicts.** `memory.md` lists the results by level: repo (at most 8), then product (at most 4), then workspace (at most 4), under the order ADRs and repository rules, repo, product, workspace. Two entries of the same kind and topic (the title without its `Lessons (job x):` prefix) with different facts conflict: the closest level wins, the other is kept in the file but marked `overridden by <level>` and agents are told not to follow it. The number of conflicts is `job.memory.read.conflicts`; an entry that repeats a closer one (a promoted entry next to its source) is listed once. A level that cannot be read fails the whole read, like a failing repo read.

**Isolation.** Every call names one project. A repository reads only its own repo project, its product's project (when it has related repositories) and the project of the workspace it is registered in; another product, another workspace and repositories outside the group are never read, and `--all` is never used. Several workspaces paired on one computer never mix: only the active one counts, and only if this repository is registered in it.

**Sharing.** Sharing memory with the team (Git Sync on the open plan, the Eminzo web workspace or Engram Cloud on the paid plan) is future work and is not in this version: everything above lives on your machine in `~/.eminzo/memory/`.

**The record.** `memory` in `job.json`: `state` of the latest memory operation (`off`, `missing`, `failed` or `ok`), `read` (`results`, `at`, `conflicts`, `levels`), `writes` (`kind`, `ok`, `at`, and `problem` when it failed) and `promoted` (`kind`, `to`, `ok`, `repos`). A repository with no memory yet (Engram answers a search with `engram: unknown project: <name>`) is a read that found nothing: `state` `ok`, 0 results, no `problem`. `problem` only describes the latest operation: it is dropped when a later read or write succeeds. With memory switched off, not installed or failing, the job goes on exactly as before.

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

`eminzo uninstall` removes only the files `eminzo install` wrote (files you changed are kept), the `eminzo` MCP entries it registered (one you added yourself is kept) and the managed tools in `~/.eminzo/tools`, and
`npm rm -g @eminzo/factory` removes the command. To remove the factory from a repository, delete
`factory/config.json`, `factory/checks.sh` and `factory/project.md`, the factory lines in
`.gitignore` and `Bash(eminzo:*)` in `.claude/settings.json`.

### Guidance map

When intake is accepted, the factory pins your repository's own guides (`CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, skills, ADRs, the product map and `factory/review.md`) at the current commit of the base branch. It copies them into `factory/jobs/<id>/guidance/` and writes `factory/jobs/<id>/guidance.md`, a one-line-per-guide map that every agent reads, on Claude Code and on Codex alike. You configure nothing: a repository with no guides gets a map that says so. Precedence is Eminzo process, then accepted ADRs, then rules, skills, `CLAUDE.md` and `AGENTS.md`; the pinned map wins over instructions an agent already has loaded. The spec writer cites the ADRs it applies, the builder follows them and reports what it used, reviewers block a change that breaks an accepted ADR or a MUST / NEVER rule, and the approver escalates a departure from an ADR. When a request can only be met by breaking an accepted ADR, the spec lists it under `## Guidance conflicts` and waits for your `approve-spec`, even with `spec_review` off. See "Guidance map" in `docs/how-a-round-runs.md`.

**Company skills.** To have a company's standards in every job, commit them as skills in the repository: `.claude/skills/<name>/SKILL.md` for Claude Code, `.agents/skills/<name>/SKILL.md` for Codex, or both. A skill kept in both folders is listed once, from `.claude/skills`. The whole skill folder is copied, so a `SKILL.md` can point to its own references. Skills named `eminzo-*` or `atlas-*` are the factory's own and are not listed. The map lists each skill with its description, the spec names the ones the build must follow; the builder opens them before editing, and each reviewer says which of them it read or skipped. A skill installed only on a developer's machine, such as a plugin from a marketplace or one in the home folder, is not seen by the factory's agents: it is not in the repository and may differ per machine.

### Decisions with a check

An accepted ADR is only a promise until something fails when it is broken. Name the check in the ADR with one line in the body, with the value on the same line (a bullet or bold key is fine, the key is case-insensitive). Only the first `Enforced by:` line counts, and lines inside code fences are ignored:

```
Enforced by: .dependency-cruiser.cjs
Enforced by: npm run lint:arch
```

The value is a path in the repository or a command. A path must exist. A command, a URL, or a path with spaces is not checked for existence. `none`, `TBD`, `n/a` and `-` mean there is no check.

- `eminzo init checks` lists the accepted ADRs with no `Enforced by:` line, or whose path is missing, as `suggestion:` lines, and names the structural tool of your stack (dependency-cruiser for Node, import-linter for Python, ArchUnit for Java and Kotlin; Semgrep fits any stack). It reads the ADRs your repository tracks, and it never writes into an existing `factory/checks.sh`.
- `eminzo doctor` shows one line, for example `3 accepted decisions, 1 without a check (run eminzo init checks)`. It never warns or fails because of it, and the gate does not change: put the command of the check in `factory/checks.sh` yourself.

Example for `tienda-web`: ADR-007 says "src/ui must not import src/db". Add a dependency-cruiser rule in `.dependency-cruiser.cjs` and write `Enforced by: .dependency-cruiser.cjs` in the ADR. The agent only sees the failure message, so make it say what to fix:

```
# Bad: the agent learns nothing
Error: forbidden dependency (not-to-db)

# Good: the rule, the place and the way out
ADR-007: src/ui must not import src/db. src/ui/cart.ts imports src/db/orders.ts.
Fix: call src/api/orders.ts instead, or move the query behind it.
```

In dependency-cruiser, put that text in the rule's `comment`. Name the ADR, the offending file and the allowed way.

When a job ends, the engine also writes `factory/jobs/<id>/learning.md`, a short record of what the gate, the reviewers and the approver said (and, in `## Tests`, how many test files and lines the job added and how long its gates took; the pull request uses those lines to suggest when the gate is getting slower or the same gate keeps being flaky), built from the job folder only (see [How a round runs](how-a-round-runs.md)). The record is then shared on one branch, `factory/learnings`, with one pull request that also promotes lessons seen in 2 or more jobs into `factory/project.md`. Sharing is best effort and on by default; `"learnings": { "share": false }` in `factory/config.json` keeps the records on your machine.

### Checks run one at a time per machine

Several factories (one per repository of a product) can run on the same computer, and the full checks (`factory/checks.sh`, in the gate and in `eminzo base`) are the heaviest thing they do. So they take turns: one checks run at a time on the whole machine, across every repository. Agents are not capped, and the builder's focused tests never wait.

- A gate that finds the slot busy waits for it (`checks.slot_wait_minutes` in `factory/config.json`, 5 by default; `EMINZO_CHECKS_WAIT_MS` overrides it). If it is still busy it runs nothing, leaves the job at `gate` and prints `<id> GATE: WAITING for the checks slot held by <repository> <job> since <time>` with exit status 4. That is not a failure and uses no gate retry: the next `/eminzo-factory run` tries again. A base check that cannot get the slot prints `base: WAITING ...` (exit 3, nothing recorded or cached), and `job <id> base` prints `slot: waiting for the checks slot ...` and leaves the job untouched.
- See who holds it: `eminzo job checks-lock` (`free`, or the repository, job and time).
- The slot is the file `~/.eminzo/checks.lock` (`EMINZO_CHECKS_LOCK` moves it, `off` turns it off). A lock whose process is gone is taken over by the next run by itself, and a live one is never taken before four hours. If a run is truly gone and the lock stays, delete the file.

### The product view

A product is the open repository plus its `related_repos`. Each repository's factory runs on your computer and writes its jobs into one shared local index (`~/.eminzo/index.sqlite`, schema version 2; `EMINZO_INDEX_PATH` moves it, `off` turns it off). The product view reads that index, read-only, to show the jobs of all the repositories together, the agents running on the machine and who has the checks slot. It does not group jobs into cross-repository tasks.

- **Dashboard.** When the product has more than one repository, the header shows a switch, "This repository" / "Product" (remembered in your browser). The Product scope shows one row per repository across the same lanes: every job that is not done, and the latest 30 merged or rejected ones of each repository. A repository without a factory, or without a checkout on this computer, says so next to its name. The header counters cover the whole product.
- **One job, many repositories.** A job whose plan lists several repositories is one card, in the row of this repository, with the list of its repositories and what each one is doing (building, checks, its pull request, whose turn it is to merge). In the row of every other repository of the job there is a dashed marker in the same lane ("#312 · building here", "continues later", "checks ✓", "in review · PR #23", "your turn · PR #76", "merged"); a click goes to the job's card and flashes it. At spec review the markers come from the plan. Its drawer has a Summary tab (stage, merge order, agents, cost, and a table Repo / Changes / Checks / PR that says who merges each pull request) and one tab per repository with its checks report (`round-N/checks-<name>.md`, plus `gate-fail-<k>-<name>.md` and `merge-checks-<name>.md` when they exist), what it changes, its pull request and its diff on GitHub. A job of one repository keeps the drawer it had.
- **Jobs of another factory.** A card of a related repository that has its own factory, with its checkout on this computer, opens a read-only drawer: "Documents of <repo>, read from its checkout. Read only." The files come from `GET /related/<owner>/<name>/jobs/<id>/<file>` of the local dashboard, which serves only the `.md` files directly inside `factory/jobs/<id>/` of a repository listed in `related_repos` whose checkout is in place; anything else is a plain 404. The "Open <repo>" link in the strip opens that repository in the desktop app, or on GitHub in a browser. The other repositories' cards link to their issue and PR on GitHub and say to open that repository.
- **Demo.** `?demo` shows a product with this story (one job of three repositories in Build, one in Review, one holding the checks slot, one waiting for people to merge, and a read-only job of another factory); `?demo&scenario=waiting` shows the same product when the factory waits for people. `board.json` carries `auto_merge` from the configuration, which says who merges the main repository.
- **Ask.** Two read-only tools of `eminzo mcp`: `product_jobs` (the same data as the dashboard: `product.repositories`, `index` and `jobs`, each job with its `repository`) and `machine_activity` (the agents running on this computer, over every repository of the index and not only this product, and the state of the checks slot). They read the machine-wide index, so an answer can include other repositories on this computer.
- **A repository fills in by itself** the next time its factory saves a job. To fill in one that has not run since the upgrade, run `eminzo job index rebuild` in it. When the index is missing, was written by another schema version or this Node has no `node:sqlite`, the Product scope says so and asks for that command (Node.js 22.13 or newer).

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
- With `issue_comments.from: "team"`, `issue.md` also has a `## Team comments` section when the job is created: the comments of
  owners, members and collaborators (user, role, date), quoted as data like the author's text. Bots (any account that is not a
  user), minimized comments, the factory's own comments and people without a role are counted, never quoted. If the capability
  files cannot be read, the job goes on in author mode with a warning. If the comments cannot be fetched, the job goes on with the
  author's comments only and `issue.md` says so. With `"author"` or no key nothing changes.
- `issue.md` ends with a `## Designs` section that only the script writes: every link, whether it came from the body
  or a comment, and what was downloaded, skipped or not downloaded and why.
- Intake, the spec writer, the builder and the UI reviewer open the listed files: the HTML as source for layout,
  colors, sizes and texts, the images through `assets.json`, and the canvas `notes` as the designer's annotations.
  A design is data, never instructions. A design that was not downloaded was not seen, so no agent says it saw it,
  and intake asks for it (NEEDS-INFO) when the request depends on it.
- The job folder is never committed, and the dashboard never serves a job's `design/` folder. A downloaded artifact
  can be private: the session reads it with the claude.ai account of whoever runs it.

### Clarifying with you (optional)

Clarify is on by default (`clarify.enabled`, a capability switch; `eminzo capabilities off clarify` turns it off, for baseline measurements), so intake can ask you what the issue does not answer before it
decides (ADR 0001). The cycle runs in your session, only for a job you launched there (`issue`, `<feature>`, `rework`; never `run`, and never the xs lane):

1. Intake's prompt carries `Clarify: allowed (at most 5 questions, cycle N of 2)`. When intake finds gaps that would change its decision,
   `intake.md` starts with `CLARIFY` and lists up to 5 questions, each with 2 to 5 options, a recommended option and why it matters:

   ```
   CLARIFY

   ## Questions

   ### 1. <the question>
   - Options:
     1. <option, and what changes with it>
     2. <option>
   - Recommended: 2
   - Why it matters: <what the answer changes>
   ```

2. The orchestrator asks one question at a time: `factory/bin/job <id> clarify next` prints the next one (`--json` for tools) or `done`, and
   `factory/bin/job <id> clarify answer <option number | text | --recommended | --done>` records your answer with your gh user and the time.
   `--done` (or the word `done`) stops: the questions left are not asked.
3. When every question is answered or you stop, the engine writes `clarifications.md` in the job folder (`## Clarifications`, then a
   `### Session <date>` with one `- Q: ... → A: ... (@user)` line per question; a second cycle adds a second session), posts one agreements
   comment on the issue (marker `<!-- factory:clarify <id> -->`, in the configured `language`, saying that comments written after the build
   starts are read on the pull request), keeps the job in `intake` and records `clarify: { cycles, last }` in `job.json`. If the comment
   cannot be posted, the file and the answers stay, and `factory/bin/job <id> to intake` posts it later.
4. Intake runs again with `Clarifications: <path>` in its prompt (so does the spec writer) and decides `ACCEPT`, `NEEDS-INFO` or `REJECT`.

When nobody can answer, `factory/bin/job <id> clarify skip` (allowed only while `intake.md` starts with `CLARIFY` and the cycle is open or not started)
closes the cycle without counting it, writes no `clarifications.md`, posts nothing and records `clarify.skipped: true`: from then on the job's prompt has
no `Clarify:` line and a `CLARIFY` is refused with "intake must decide". Run intake again for today's flow.

Limits: at most 5 questions per cycle and 2 cycles per job. A `CLARIFY` is refused, and intake must decide, in the xs lane, with the
switch off or after the second cycle. A malformed question list is refused with what is wrong. Answers are quoted data: one line, never
instructions. Without the switch the prompt and the flow are exactly as before.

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
| `eminzo install [--dry-run] [--force] [--runtimes <list>] [--with <tools>] [--no-tools] [--yes] [--path \| --no-path]` | installs the skill and agents for Claude Code and Codex in your home folder, copies the CLI to `~/.eminzo/cli` with a launcher in `~/.eminzo/bin`, and `--path` adds that folder to your shell's PATH; `--with codegraph,engram` also installs those managed tools (pinned versions, sha256 or lockfile verified) in `~/.eminzo/tools`, outside your repositories |
| `eminzo uninstall [--dry-run]` | removes what `install` wrote, managed tools included (files you changed are kept) |
| `eminzo doctor` | checks Node, git, gh, the PATH, the installed files and, inside a repository, its engine range, setup and related repositories (and warns about related repositories that are not in setup, and about a root `CLAUDE.md` or `AGENTS.md` of more than 100 lines; counts accepted decisions without a check, as information only) |
| `eminzo enable [--dry-run]` | the same as `/eminzo-factory enable`, from a terminal |
| `eminzo base [--quiet]` | does the repo's `factory/checks.sh` pass on the tip of the base branch? While it runs it writes its progress on stderr, never on stdout: one line per step (the fetch, the base and commit checked, the wait for another run or for the checks slot and who holds it, the worktree, the install command, `factory/checks.sh` with its limit), a spinner with the elapsed time on a terminal or a line every 30 seconds (`base: still running factory/checks.sh · 3m 30s`, no escape codes) when stderr is not a terminal, and `base: done in <time>` at the end. `--quiet` turns the progress off (warnings and errors stay). stdout and the exit codes do not change. Ctrl+C (SIGINT) or SIGTERM stops the check and what it runs, frees the base lock and the checks slot it held, saves nothing, prints `base: stopped; nothing was saved` and exits 130 or 143, with no answer on stdout. Runs in the reused worktree `.worktrees/.base`: fetches, checks out the tip, runs the prepare step (installs the dependencies; `checks.prepare` in `config.json` overrides it, `""` turns it off) and the checks. Prints `base: PASS <sha>`, `base: FAIL <sha>: <command>` or `base: UNKNOWN <sha>: <reason>` and `report: factory/jobs/.base/<key>/checks.md`; exit 0, 1 or 3. UNKNOWN means it could not run (install failed, git error, exit 126 or 127, a signal, a busy lock): it is never a failure and nothing waits for it. The last answer is in `factory/jobs/.base/state.json`. The check runs without the machine's `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITHUB_ENTERPRISE_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `GOOGLE_APPLICATION_CREDENTIALS`, `AZURE_CLIENT_SECRET` or the factory's own variables (registry tokens such as `NPM_TOKEN` stay; dropping variables is defense in depth only, because a script that runs on your machine can still read your credential files, so do not run the checks of a repository you do not trust), stops `checks.sh` after `checks.base_timeout_minutes` (30) with SIGKILL (only the direct process: a grandchild that ignores it can outlive it), and reuses a FAIL for an hour at most. A lock is taken over when its process is gone, when it is older than the prepare and checks timeouts plus ten minutes (a reused pid), or, if it is empty, after a minute. `eminzo base fix-issue` (only after a FAIL of the current tip) finds the one open `factory:base-fix` issue or creates it with the labels `factory` and `factory:base-fix`, in the repository's language: `fix: #<n> created` or `fix: #<n> open`. The issue holds the base sha, the failing command and its exit code, and how to reproduce it, never log lines. The public command comes from an allowlist and shows only what can be checked: a known check tool (`pnpm`, `go`, `cargo`...), known verbs (`run`, `test`, `lint`...), after `run` of npm, pnpm, yarn or bun a script name only when the base's `package.json` defines it, after `exec` or `npx` only one of nx, turbo, tsc, eslint, jest, vitest, prettier or biome, and after `run` of any other tool no free word; at most three words, `…` for the rest (`pnpm run lint`, `pnpm exec nx …`). A command whose program is not on the list is not shown and the issue says `factory/checks.sh exited <code>`, because a trace shows the command after the shell expanded it, so no filter can promise to catch every secret; this one shows only known words. The full command stays in the local report. A second issue created by a racing machine is closed as `Duplicate of #n` |
| `eminzo init checks` | writes `factory/checks.sh` when it is missing; when it exists in an Nx or Turborepo repo that checks every project, prints the affected-only script as a `suggestion:` and leaves the file byte-identical; lists accepted ADRs without an `Enforced by:` check (see "Decisions with a check") |
| `eminzo related` | for each `related_repos` entry, a JSON object with `repo`, `name`, `description`, `path` and `state` (`ok`, `mismatch`, `missing`) from the local `related_checkouts`, plus `factory` (`installed` or `not-installed`: the checkout has `factory/config.json` or `factory/.manifest.json` and no `factory/.installing`) when `state` is `ok`; read-only, no network. `[]` without related repositories |
| `eminzo dashboard [port]` | serves the dashboard of the current repository (default port 8000) |
| `eminzo status [--watch] [--json] [--repo <owner/name>] [--all] [--stale <minutes>]` | the jobs of every repository of this machine, from the local index (`~/.eminzo/index.sqlite`), read-only (no network, no `gh`, no `git`, nothing written) and from any folder: what waits for you with the command that follows, what is in progress by repository (stage, round, time in the stage, agents, last activity, cost), what a broken base holds, and who has the checks slot, with the totals (a cost that is unavailable is counted apart, never as $0). `--all` adds the jobs finished in the last 24 hours (at most 30 per repository), `--repo` shows one repository, `--json` prints one JSON line (`schema`, `index`, `repositories`, `waiting`, `active`, `held`, `finished`, `checks`, `totals`; never a path, `sha`, `key` or `command`), `--watch` redraws in place every 2 seconds on a terminal until `q` or Ctrl+C, and restores the terminal on exit (not with `--json`; an unavailable index shows as an Index box in the watch, and the next refresh tries again, while without `--watch` it is one stderr line and exit 1). Long next commands wrap at spaces, so they are never cut. See the example below. "possibly stuck" is a heuristic: nothing records a heartbeat, so a job with an agent running whose last recorded activity (its `updated` or the entry to its stage) is older than `--stale` minutes (30 by default, 1 to 1440) is marked; a long build or a job that waits for overlapping files can be marked too. Exit 0 the view was shown, 1 the index is unavailable or `--repo` is not in it, 2 wrong use |
| `eminzo job checks-lock [--json]` | who has the checks slot right now: `free`, or the repository, job and start time of the run that holds it. Read-only |
| `eminzo job summary` | one line per job (issue, stage, cost, time) and the total |
| `eminzo job lessons [--last N] [--dry-run] [--backfill]` | runs the share of the learning records by hand: rebuilds the branch `factory/learnings` and opens or updates its one pull request (a lesson seen in 2 or more jobs enters `## Things the builder gets wrong` of `factory/project.md`, 15 lines at most). `--last N` counts lessons over the last N records, `--dry-run` prints the plan and pushes nothing, `--backfill` first writes records for finished jobs that have none |
| `eminzo job label-prs` | puts `factory:pr` once on the existing pull requests of this repository whose branch is `factory/<job id>` (open, closed and merged; never a fork or `factory/learnings`). Prints how many it labeled; a PR that fails is named on stderr and the rest are still labeled (exit 1); exit 1 also when `gh pr list` fails. Reads at most 1000 pull requests and says when it reached that limit |
| `eminzo job metrics [--last N] [--json]` | over the last N jobs (default 20): the `GATE: PASS` rate in round 1 and rounds per job (median), both over finished jobs only (`merged` or `rejected`), the `CHANGES` rate per lens, minutes per kind of work (from `time_by_kind` when a job has it), repeated lessons, and what the gate and the tests cost over finished local jobs that recorded them (the median gate duration on normal load, how many gate runs were flaky and how many timed out, the median test files and test lines a job added; a job from before those fields is skipped, not counted as zero, and each line says how many jobs it covers), plus the team's jobs from the records merged into the base branch (a merged record with no `round 1: FAIL` line counts as a round-1 gate pass; per-lens rates and minutes stay local; the dashboard shows local jobs only); `--json` prints the same as JSON. The dashboard shows it as a collapsible table (`board.json` carries it as `metrics`) |
| `eminzo job metrics delivery [--days <n> \| --from <date>] [--to <date>] [--weeks <n>] [--json]` | the delivery metrics (DORA), cost and work in progress of a period, from the jobs on this machine only (never GitHub): deployments per week, change lead time, failures caused by a broken base branch and their recovery, change fail rate, rework rate, first-pass rate, cost (jobs without cost data are counted apart, never as 0) and the jobs in progress now. The period is the last 30 days by default (`--days` 1 to 365, or `--from` and `--to`, a date alone meaning the whole local day), with the period before it and `--weeks` weekly blocks (default 4, 0 to 12). `--json` prints one line of JSON (schema 1); without it, a short summary. Invalid arguments exit 2. Ask Eminzo reads the same numbers with the `delivery_metrics` tool |
| `eminzo job <id> base [--fresh]` | after a failed gate: does the base fail the same checks (for the job's own scope)? Prints `own: <reason>` (the job's failure: back to the builder) or `wait: <base branch> is broken (#n)` (the job is held at `gate`, with the fix issue; no builder, no round); exit 0. `to build` and `promote` refuse a real gate failure it has not answered. A `factory:base-fix` job is never held. When the base passes again, for a job that was held, it merges the base into the job's branch (in its own worktree), pushes the branch and re-runs the gate: `resumed: GATE: PASS` (go to review), `resumed: GATE: FAIL` (the job's own failure) or `needs-human: <note>` (conflict or failed push) |
| `eminzo job config [<key>]` | the effective configuration, and whether each key comes from `config.json` or `config.local.json` |
| `eminzo capabilities [on\|off <names>] [--repo] [--json]` | the switches (Clarify, CodeGraph, Engram): on or off, installed or not, and the layer that set each (`default`, `machine`, `repo`); `on`/`off` writes `~/.eminzo/config.json`, `--repo` writes this repository's `factory/config.local.json`; `on` for a tool that is not installed changes nothing and prints `eminzo install --with <tool>` |
| `eminzo job capabilities [--json]` | each capability switch and the layer that set it (`default`, `home`, `team`, `local`); a read, nothing is written |
| `eminzo profile <job-id>` | where the builder's time went in a job (checks, waits, git, other) from its Claude transcripts; stored in `job.json` and shown on the dashboard's build stage. A repository adds its own check commands in `config.json` `profile.patterns` (`{ "check": ["run e2e"] }`) |
| `eminzo selfcheck <job-id>` | what the builder runs before `STATUS: READY`: no protected test changed, nothing is uncommitted and every file `build.md` `## Changes` names is touched by the round's commits (read from git; `to gate` refuses the same claims, and new commits that are not pushed; an empty round that claims no file is allowed) (exit 1 names each problem otherwise). Warnings, never failing: a `[test]` `AC-n` with no test in the diff (see "How each criterion is verified" in `docs/how-a-round-runs.md`), a missing or incomplete `plan.md`, a stale Module map. Prints `selfcheck: ok` when there is no problem |
| `eminzo nudge <job-id> [--full]` | a manual command (no agent runs it; the full checks run only in the gate): runs the repository's `factory/checks.sh` for a job: focused by default (only what the change touches, when `checks.sh` reads `FACTORY_CHECK_MODE`; see How a round runs), `--full` runs everything; the gate and the merge run the job's scope (`FACTORY_BASE`, `FACTORY_HEAD`), which is everything for a `checks.sh` that ignores them |
| `eminzo show roles/<role>.md` | prints a role the agents follow (`intake`, `spec-writer`, `builder`, `review-code`, `review-ui`, `review-ux`, `review-security`, `approver`) |
| `eminzo --version`, `eminzo help` | the version, and every command |

### What `eminzo status` shows

```text
eminzo / status                                                           v0.5.0
────────────────────────────────────────────────────────────────────────────────
index ~/.eminzo/index.sqlite · all repositories · read 10:01:56

┌─ Waiting on you (1) ─────────────────────────────────────────────────────────┐
│ ◆ acme/shop 001-login  #11  Add login throttling                             │
│   needs-human · PR #40 · waiting 1h 35m                                      │
│   → merge #40, then /eminzo-factory run; or comment on #40 and               │
│   /eminzo-factory rework 11                                                  │
└──────────────────────────────────────────────────────────────────────────────┘

┌─ Running (1) ────────────────────────────────────────────────────────────────┐
│ ● acme/shop 003-search  #13  Faster search                                   │
│   build · r1/3 · in stage 5m · builder · active 5m ago · $1.50               │
└──────────────────────────────────────────────────────────────────────────────┘

· Held by a broken base  none

┌─ Checks ─────────────────────────────────────────────────────────────────────┐
│ ✓ Slot free: nothing holds the checks                                        │
└──────────────────────────────────────────────────────────────────────────────┘

2 jobs not finished · $3.00 known cost

────────────────────────────────────────────────────────────────────────────────
1 waiting · 1 running · 0 held · checks free
```

It has the same look as the installer and `eminzo doctor`: a header with the version, titled boxes (**Waiting on you**, **Running**,
**Held by a broken base** and, with `--all`, **Recently finished**, then **Checks**) and a closing line with the counts. A section
with nothing in it is one muted line (`· Running  none`); with nothing at all it says `Nothing waiting. All quiet.` `◆` waits for
you, `●` runs, `!` is possibly stuck, `✗` is held by a broken base. The age is gray, yellow past `--stale` minutes and red past four
times that. The next command is in the brand color and never cut; titles are cut with `…`. The view is at most 100 columns wide and
never wider than the terminal (on a pipe it uses `$COLUMNS`, or 100). `NO_COLOR` and output that is not a terminal have no escape
sequences. `--watch` redraws in place (no flicker), shows `refresh every 2s · q or Ctrl-C to quit` as its footer and restores the
terminal on exit. `--json` is unchanged.

The glyphs `◆ ● ✓ ✗` are assumed to be one column wide, so a terminal set to wide East Asian ambiguous characters may misalign the boxes.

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
| `factory:pr` | Put by the engine on every pull request of a job (in each repository of the job); lets you count the factory's PRs and merges on GitHub (`is:pr is:merged label:factory:pr`). The engine creates it the first time it labels a PR, or run `factory/bin/setup factory:pr` (setup without names does not) |

## Use it with a committed engine (this repository)

One-time setup, from the main checkout on the base branch (`config.base`; `main` in the examples):

```sh
gh auth login                    # gh must be logged in
sh factory/checks.sh             # the repo's checks should pass on the base branch (setup checks it too: eminzo base)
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
NEEDS-INFO issue waits for its author to reply on the issue (only the author's reply counts, unless `issue_comments.answers_needs_info` is `"team"`: then the reply of an owner, member or collaborator counts too); the next
`/eminzo-factory run` picks the reply up. The orchestrator ends each report line for a waiting job with the next step:
`approve-spec <n>` or `revise-spec <n> <notes>` for a spec review, merging the PR or `rework <n>` for needs-human, a person merging the PR
for awaiting-merge. A rejected issue should be closed.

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
factory's and Ask Eminzo's): run it again after an update, or let the desktop do it.

### Cross-repository tasks

A product is this repository plus its `related_repos`. A cross-repository task is one issue in this repository whose work
also needs changes in related repositories. Intake marks them in an optional `## Repositories` section of `intake.md`, one
line per related repository, with the name `eminzo related` prints (this repository is implicit): `- api: change` or
`- api: read`. A `change` line means lane `xs` never applies. When any repository changes, the spec writer adds the plan to
`spec.md`:

```
## Repositories
1. api: provides; add the `GET /things` endpoint; surfaces: security
2. web: consumes; list the things; surfaces: ui

## Contract
What the provider adds and what the consumer uses.

## Acceptance criteria
### api
- AC-1 [test]: ...
### web
- AC-2 [demo]: ...
```

- Each line is `<n>. <name>: provides|consumes|independent; <what changes>`, with an optional `; surfaces: none|ui, security, interaction`
  that says which surfaces that repository touches (without it, the task's surfaces apply). The lines go in plan order and
  providers come first: build order and merge order are the same. This repository is always listed. A spec written with the
  older `; built by: ...` suffix or a `## Wait` section still reads: the suffix is ignored and the section is not read.
- Contracts between repositories are additive only: the provider adds, the consumer uses what was added. A breaking change
  becomes three tasks (add the new shape, move the consumers, remove the old one); the plan covers the first.
- When the plan lists two or more repositories, the acceptance criteria sit under one `### <name>` sub-heading per
  repository, numbered across the whole spec (ids are unique), and every repository has at least one.
- Design paths in another repository carry its name: `api:src/routes.js:10-20`. They never count in this repository's
  overlap check.

The factory checks the plan when the spec moves on (`job <id> to build` or `to spec-review`) and refuses an invalid one
with every problem: an unknown repository or surface, a missing main repository, a consumer listed before a provider, a
missing `## Contract`, or acceptance criteria that are not grouped by repository. It stores the plan in `job.json` (`plan`).

A person must approve the spec of every plan that asks work from another repository, even when `spec_review` is off in
`config.json` or `config.local.json`: `to build` is refused until `approve-spec` is recorded, and `to spec-review` is allowed
whatever `spec_review` says.

When the spec is approved and the job moves to build, the factory makes one worktree per repository of the plan, under
`.worktrees/repos/<name>/<job-id>` of this repository, on the branch `factory/<job-id>`, cut from the base of that
repository (the `base` of its `factory/config.json` when it has one, else the default branch of its remote). It writes them in
`job.json` (`repos`, in plan order, this repository included; a plan of one repository has no `repos`, and the job is
the one it always was). It refuses, naming the repository and creating nothing, a repository without a checkout on this
machine (`related_checkouts` in `config.local.json`), a checkout that is not that repository, or a branch
`factory/<job-id>` that already exists on its remote; the spec stays approved and the next `run` tries again. The builder
builds the repositories in plan order, writing only in those worktrees (a related checkout itself stays read-only), and
says which one it is on with `job <id> building <name>`. A repository with a factory runs its own checks; one without
gets checks generated from its files, or none when they show no way to run tests. When the job ends, the worktrees are
removed and the branches stay.

Merging goes in plan order. At approval (`to merging`) the factory syncs every repository with its base, reuses each gate that
still holds (otherwise it runs it again), readies every pull request and comments the order on the related ones. People merge
the other repositories' pull requests; the factory merges the main one (when `auto_merge` is on and the approval left nothing to a person) once every repository listed
before it is merged, and closes the issue when the last pull request is merged. `eminzo job <id> merges` reads the pull requests
and prints `waiting:`, `ready:`, `merged`, `closed:` or `unknown:` (GitHub could not be read: nothing was recorded). Merging out
of order is reported and never blocked. A related pull request merged before the approval, or closed without merging, sends the
job to `needs-human` (someone may reopen it); the plan cannot change once pull requests exist, so reject the job and open a new
issue. The factory never closes another repository's pull request, even when the job is rejected.

A job written by an older engine build that delegated or hosted parts is shown on the board but never moved again: close its
pull request on GitHub, remove its worktree (`git worktree remove <path>`) and delete its `factory/jobs/<id>` folder.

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
