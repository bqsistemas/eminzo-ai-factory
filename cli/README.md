# @eminzo/factory

The Eminzo AI software factory as a command, `eminzo`. A GitHub issue labelled `factory` becomes a
reviewed, gated pull request through Claude Code or Codex: intake, spec, build, a deterministic gate,
routed reviews and approval. The engine lives in this package; a repository that uses it keeps only
its own files. Source: https://github.com/bqsistemas/eminzo-ai-factory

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

It writes the `eminzo-factory` skill, the `eminzo-product` skill (the product stage, see
[The product stage](https://github.com/bqsistemas/eminzo-ai-factory/blob/main/docs/product-stage.md)) and the eight
factory agents for both tools: `~/.claude/skills/eminzo-factory/`, `~/.claude/skills/eminzo-product/`,
`~/.claude/agents/eminzo-*.md`, `~/.agents/skills/eminzo-factory/`, `~/.agents/skills/eminzo-product/`
and `~/.codex/agents/eminzo-*.toml`, and records them in `~/.eminzo/install.json`. It never
overwrites a file it did not write or that you changed (it names each one; `--force` overwrites).

It also registers the `eminzo` MCP server (the factory's read-only tools, see
[eminzo mcp](https://github.com/bqsistemas/eminzo-ai-factory/blob/main/docs/mcp.md)) in both tools, with their own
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
[ADR 0005](https://github.com/bqsistemas/eminzo-ai-factory/blob/main/docs/adr/0005-cli-installed-outside-node.md). Before it changes anything, `install` lists what it puts on the machine, and every file and
entry it adds is printed.

Then close and reopen Claude Code (or Codex): a session loads its skills when it starts.

#### The installer (on a terminal)

On a terminal, a plain `eminzo install` opens a full-screen installer in four steps, with the Eminzo logo and wordmark on the
first one:

1. **Welcome**: what will be installed, and an environment check (Claude Code and Codex with their versions, GitHub CLI signed in
   or not, git, Node.js against the required version, and whether eminzo's files are up to date). The check runs in parallel
   and stops after 2 seconds at most; a probe that has not answered is shown as unknown.
2. **Runtimes**: Claude Code and Codex. The detected ones (on the `PATH`, or with a config folder) are pre-checked; one that was not
   found can still be checked (its files are written; the MCP server is registered when the tool exists) and shows a warning.
   At least one runtime is required to continue. Only the checked runtimes get skills, agents and MCP registration.
3. **Capabilities**: CodeGraph and Engram, both **checked** by default (uncheck what you do not want), each with what it gives, its size and whether it is already
   installed. A checked one is installed if needed **and turned on** in `~/.eminzo/config.json` (the installer merges only `code_index.enabled` and `memory.enabled`);
   an unchecked one is not downloaded and is turned off. Clarify is always on and is not offered. A re-run starts from that file (see Capability switches in the guide).
4. **Review**: exactly what will be written and downloaded, and where. `Enter` installs; progress per item (download, checksum,
   unpack or `npm ci`) and a summary with what failed, the command to retry it and the next steps follow.

Keys: `Up`/`Down` or `j`/`k` move, `Space` toggles, `Enter` continues or installs, `b` (or `Backspace`/`Left`) goes back, `q` or
`Esc` cancels before the install starts (nothing is written), `Ctrl-C` stops at any time, any key leaves the summary. The
terminal is restored on exit, on Ctrl-C, on SIGTERM and on an error. Cancelling exits 1; a failed tool exits 1; Ctrl-C exits 130.

It opens only when stdin and stdout are both terminals, `CI` is not set, `TERM` is not `dumb`, and no choice was made by a
flag. Otherwise (a pipe, CI, the desktop app, an agent, or any of `--runtimes`, `--with`, `--no-tools`, `--dry-run`, `--yes`) the
text install runs with the same output as before. `--runtimes claude,codex` limits the install to those runtimes (default:
both); `--yes` asks nothing and takes the defaults: every runtime found on this machine (both when none is) and both tools
(`--yes` installs both tools, `--no-tools` skips them, `--with engram` picks a subset). `--force` and `--no-mcp` work in both.

The look follows one palette (`#0B1117` background, `#39FF14` brand (Eminzo green), `#E6EDF3` text, `#8B949E` secondary, `#303B45` borders) in
truecolor, with a 256-color fallback; `NO_COLOR` removes every color. The installer does not paint the background: it keeps
your terminal's own, so a light theme or a transparent window still works, and plain text uses your default foreground.
The panels sit side by side from about 100 columns and stack below; the logo shows from 90 columns when the window is tall
enough (about 34 rows) and only on the first step.

The logo is an inline image where the terminal supports one: iTerm2 and WezTerm (OSC 1337) and Kitty and Ghostty (the Kitty
graphics protocol), using `cli/assets/brand/eminzo-logo.png` (240 px wide, under 30 KB, sent with the name eminzo-logo.png). It is never sent inside tmux or screen, with `NO_COLOR`, or
with `EMINZO_NO_IMAGES=1`; any other terminal gets pre-rendered text (`cli/assets/brand/logo.json`, 26x11 cells of half
blocks in two greens, in truecolor, 256 colors or monochrome). Nothing decodes an image at runtime. To regenerate them (dev time only, 8-bit
RGBA non-interlaced PNGs): `node cli/scripts/render-logo.mjs cli/scripts/brand/eminzo-mark-source.png --make-mark` crops, sizes and quantizes the shipped PNG, then
`node cli/scripts/render-logo.mjs` renders the text from the source mark (`node cli/scripts/preview-logo.mjs out.png --compare cmp.png` draws it to look at).

#### Managed tools (optional)

```sh
eminzo install --with codegraph,engram   # also install these tools
eminzo install --no-tools                # no tools (what a plain `eminzo install` does today)
```

CodeGraph (an npm package) and Engram (a binary from its GitHub release) are installed by eminzo itself, outside your
repositories, into `~/.eminzo/tools/<name>/<version>/`, and run by absolute path, never from your `PATH`: a copy you
installed yourself is neither used nor touched. Each version is pinned in the manifest the CLI ships
(`cli/tools/manifest.json`): CodeGraph installs with `npm ci --ignore-scripts` from the lockfile shipped beside it (it ships prebuilt native
binaries as per-platform optional packages; `npm ci` fetches only yours and nothing is compiled), and Engram
downloads its platform's archive (https only, 120 s timeout, 200 MB cap) and checks its sha256 against the manifest before unpacking.
Unpacking uses the system `tar` by absolute path (`/usr/bin/tar`, or `System32\tar.exe` on Windows), and npm runs through the
npm next to the `node` that runs eminzo, without a shell (on macOS and Linux it falls back to `npm` on the `PATH` when that
one is not found; Windows refuses instead).

What is verified: for Engram, the archive's sha256 before unpacking, and the sha256 of the installed binary, which `eminzo doctor`
rechecks. For CodeGraph, npm checks the sha512 of every package against the lockfile while installing, and eminzo records the
sha256 of the file the entry resolves to (the launcher behind `node_modules/.bin/codegraph`) and `doctor` rechecks it; the other
files under `node_modules` are not hashed again after install. The network is used only by `eminzo install`, never during a job. A tool that fails
to install never undoes the skill and agents: it is reported, the others still install, and `install` exits 1 (run it again
to retry). `eminzo doctor` lists each tool as `not installed` (fine, they are optional), `installed vX` or `broken` (a
warning; the binary is missing or changed), and `eminzo uninstall` removes `~/.eminzo/tools` and nothing outside it.
To bump a version, open a pull request that changes the manifest and its lockfile (for Engram, the new `checksums.txt` values).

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
lists the files first. When your base branch is not GitHub's default one, `eminzo enable --base origin/dev` starts
from that branch, writes `"base": "origin/dev"` in `factory/config.json`, opens the pull request into `dev` and accepts
being on another branch; only the remote `origin` is accepted, and the branch must exist on it.) It checks the repository (clean tree, default branch, GitHub origin, gh signed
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
- `factory/config.json`:
  - `language` is `"es"` by default: the agents write their issue comments, specs and reviews in it.
    Use `"en"` (or `"pt"`) if your team works in another language.
  - `auto_merge` is `true` by default: the factory merges a pull request it approved. Set it to
    `false` to merge every pull request yourself.
  - `learnings.share` (`true`): the engine shares each job's learning record on the branch `factory/learnings` and keeps one pull request open for it. `false` keeps the records in the job folders. Anything but a boolean is refused.
  - `lessons.required` (`false`): when `true`, moving a job to `merging` is refused unless its `decision.md` has a `## Lessons` section (lines, or `None`). The default is `false` on purpose and is a pending human decision: turning it on by default means updating the protected job test fixtures, which write a `decision.md` without `## Lessons`.
  - `concurrency` (3 jobs at a time), `max_rounds` (3 build rounds per job; a failed gate going back to build does not use one), `checks.max_gate_retries` (3: how many times a job may go back from a failed gate to build, in total; past it `to build` is refused and the job goes to `needs-human`; an invalid value falls back to 3), `checks.max_runs_per_round` (accepted and ignored: the manual nudge no longer counts its runs), `checks.suite_commands` (a list of full-suite command strings, for example `"npm test"`: the builder's Bash hook `guard-tests` refuses exactly these, plus `factory/checks.sh` and the nudge, because the full suite runs only in the gate; the same command followed by a path, a test name or a test-selection option (`-k`, `--tests`, `-Dtest`...) is targeted and allowed; `eminzo setup` and `eminzo enable` write it for the `checks.sh` they generate and never overwrite it; for a `checks.sh` that already exists, setup only prints a `suggestion:` with the exact line and the team adds it; Claude only, Codex has no hooks; not a `config.local.json` key), `checks.prepare` (the command `eminzo base` runs in `.worktrees/.base` to install the dependencies before the checks; by default the one the lockfile names, `""` turns it off), `checks.base_timeout_minutes` (how long `eminzo base` lets `factory/checks.sh` run before it kills it and answers UNKNOWN; 30), `selfcheck.ac_pattern` (regex that finds an `AC-n` in the test lines a branch adds; default `AC-\d+`, Python `(?:AC-|test_ac_)\d+`; `eminzo selfcheck <id>` uses it), `spec_review` (off) and the
    models per risk level can stay as they are to start.
  - `related_repos` (optional, at most 20): the repositories related to this one, each `{ "repo": "owner/name", "description": "..." }` with a plain-text description of 1 to 500 characters. The main repository and duplicates (any case) are invalid. `/eminzo-factory setup` describes these repositories in `factory/project.md` (see "Run setup"); `eminzo doctor` warns about invalid entries and about related repositories that are not in setup.
  - Before `STATUS: READY` the builder runs `selfcheck`: it fails only when a protected test changed or something is uncommitted. Process rules are warnings that never fail it: a `[test]` `AC-n` with no test, a high-risk job with a criterion that is not `[test]`, a change to code with no `[test]` criterion, a missing or incomplete `plan.md`, a Module map that misses new modules. The gate lists the warnings under `## Process warnings` in `context.md` for the reviewers and the approver, and comments them on the PR when it passes. The Claude builder also has a `PreToolUse` hook (`protect-tests`) that denies Edit/Write/MultiEdit/NotebookEdit on protected tests and on the main checkout (except the job's `build.md`/`plan.md`). Bash is out of scope and the gate is the backstop. With the installed CLI, a stale or partial install makes `eminzo` exit 1, which Claude treats as non-blocking: that protection is off until you run `eminzo install`.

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

Read `factory/project.md`, fix anything wrong, and commit it so the whole team shares it:

```sh
git add factory/project.md
git commit -m "docs(factory): project context from setup"
git push                   # or open a pull request if your default branch is protected
```

`eminzo doctor` now shows `✓ Setup` and `✓ Engine range`.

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
So does `sync.url`, the Eminzo web that `eminzo sync login` pairs with (see the command reference); it can also go in
`~/.eminzo/config.json` for every repository of the computer. `eminzo sync login --url <address>` names the web for that
one login and ignores `sync.url`.
The folder where you cloned each related repository is also personal: `related_checkouts` lives in `factory/config.local.json`
(`git` ignores it), as `{ "owner/name": { "path": "/absolute/path", "account": "login" } }` with `account` optional; a slug
that is not in `related_repos` is ignored. It is not an override of a team value.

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
the layer that set it (`default`, `home`, `team` or `local`), one line per value, so two values of `issue_comments` can come from different layers; with `--json`, each capability also has `sources` (the layer of each value) next to `source` (the highest one). It changes nothing.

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

A new patch version inside the pinned range works right away. The engine refuses to run when the
installed version is outside the `"engine"` range in `factory/config.json`, and what to do depends on
which side is behind:

- **The repository is behind** (the installed eminzo is newer than the range, for example `0.3.3`
  against `"0.2.x"`): move the repository forward with `eminzo pin` (it proposes the installed
  minor, here `0.3.x`; or `eminzo pin <range>`). It opens a pull request that changes only the value
  of `"engine"`, without touching your working tree or your current branch, and never merges it: a
  person reviews it. Do not downgrade the global CLI to satisfy the old range: that breaks every
  other repository already on the newer version.
- **The installed eminzo is behind** (older than the range): `npm i -g @eminzo/factory@<range>`,
  then `eminzo install`.

`eminzo doctor --json` reports the same facts on its `engine` check: `installed`, `range`,
`direction` (`ok`, `none`, `invalid`, `repository-behind`, `cli-behind` or `other`) and `suggested`.

### Removing it

`eminzo uninstall` removes only the files `eminzo install` wrote (files you changed are kept), the `eminzo` MCP entries it registered (one you added yourself is kept) and the managed tools in `~/.eminzo/tools`, and
`npm rm -g @eminzo/factory` removes the command. To remove the factory from a repository, delete
`factory/config.json`, `factory/checks.sh` and `factory/project.md`, the factory lines in
`.gitignore` and `Bash(eminzo:*)` in `.claude/settings.json`.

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
| `engine X does not satisfy "R" in factory/config.json: this repository pins...` (the repository is behind) | `eminzo pin` opens a pull request that moves `"engine"` to the installed minor; do not downgrade the CLI |
| `engine X does not satisfy "R" in factory/config.json; install a matching version...` (the CLI is behind) | `npm i -g @eminzo/factory@R`, then `eminzo install` |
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
issue labelled `factory`. With the default (`"own"`), new issues start only through the commands above. A developer can
opt out on their machine with `"run_mode": "own"` in `factory/config.local.json`; a local file
never turns the queue on.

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
| `eminzo install [--dry-run] [--force] [--no-mcp] [--runtimes <list>] [--with <tools>] [--no-tools] [--yes] [--path \| --no-path]` | installs the skill and agents for Claude Code and Codex in your home folder, copies the CLI to `~/.eminzo/cli` with a launcher in `~/.eminzo/bin` (works with any Node 22.13+), and registers the `eminzo` MCP server in both; it lists everything it adds. `--runtimes claude,codex` limits it to those runtimes (default both); `--yes` asks nothing: every runtime found here and both tools (`--no-tools` skips them). `--with codegraph,engram` also installs those managed tools (pinned, checksum-verified, in `~/.eminzo/tools`; a failing tool makes the exit status 1 without undoing the rest); `--with` with `--no-tools` or an unknown tool is refused (exit 2) |
| `eminzo uninstall [--dry-run]` | removes what `install` added, `~/.eminzo/tools` included (files you changed and MCP entries you added yourself are kept) |
| `eminzo doctor` | checks Node (22.13 or newer, the active one and the launcher's), that `node:sqlite` loads, git, gh (signed in, token scopes), Claude Code and Codex, the CLI copy and launcher in `~/.eminzo`, the PATH, the MCP registrations, the installed files and, inside a repository, its engine range, setup and related repositories (and warns about related repositories that are not in setup, and about a root `CLAUDE.md` or `AGENTS.md` of more than 100 lines; counts accepted decisions without a check, as information only) |
| `eminzo enable [--dry-run] [--json] [--base <remote>/<branch>]` | the same as `/eminzo-factory enable`, from a terminal. `--base origin/<branch>` starts from that branch instead of the default one (only `origin`; the branch must exist there), writes it as `base` in `factory/config.json` and opens the pull request into it; a missing value, a value starting with `-`, another remote or a branch that is not safe is refused (exit 2) and a branch that does not exist on origin is refused, with nothing written |
| `eminzo pin [range] [--json]` | opens a pull request that changes `"engine"` in `factory/config.json` to `range` (default: the installed minor, e.g. `0.3.x`) on the branch of `base` in this checkout's `factory/config.json` (the default branch of origin when the checkout has no such file; a `base` that is not `origin/<branch>` is refused); refuses an invalid range, one the installed eminzo does not satisfy, the current value, a missing `factory/config.json` or gh not signed in; your checkout and branch are not touched and it never merges |
| `eminzo base [--quiet]` | does the repo's `factory/checks.sh` pass on the tip of the base branch? Shows its progress on stderr (a line per step, a spinner with the elapsed time on a terminal or a line every 30 s otherwise, `base: done in <time>`; `--quiet` turns it off); stdout and the exit codes are unchanged, and Ctrl+C or SIGTERM stops it clean (locks freed, nothing saved, exit 130 or 143). Runs in the reused worktree `.worktrees/.base` after the prepare step (`checks.prepare` in `config.json`, else the one the lockfile names, `""` turns it off). Prints `base: PASS <sha>`, `base: FAIL <sha>: <command>` or `base: UNKNOWN <sha>: <reason>` and the report path; exit 0, 1 or 3. UNKNOWN means it could not run and is never a failure. `eminzo base fix-issue` (only after a FAIL of the current tip) finds the one open `factory:base-fix` issue or creates it with the labels `factory` and `factory:base-fix`: `fix: #<n> created` or `fix: #<n> open`. The issue holds the sha, the failing command and its exit code, and how to reproduce it, never log lines; the public command shows only known words (check tools, verbs, a script name that package.json defines, a few binaries after exec), anything else is dropped and the full command stays in the local report |
| `eminzo init checks` | writes `factory/checks.sh` when it is missing; in an Nx or Turborepo repo whose file checks every project, prints the affected-only script as a `suggestion:` and never overwrites; lists accepted ADRs without an `Enforced by:` check |
| `eminzo dashboard [port]` | serves the dashboard of the current repository (default port 8000) |
| `eminzo mcp` | the factory's state (jobs, rounds, waits, cost, queue) as read-only tools for Claude Code, Codex and the desktop's Ask Eminzo, over stdin/stdout; see [eminzo mcp](https://github.com/bqsistemas/eminzo-ai-factory/blob/main/docs/mcp.md) |
| `eminzo status [--watch] [--json] [--repo <owner/name>] [--all] [--stale <minutes>]` | the jobs of every repository of this machine, from the local index (`~/.eminzo/index.sqlite`), read-only (no network, no `gh`, no `git`, nothing written) and from any folder: what waits for you with the command that follows, what is in progress by repository (stage, round, time in the stage, agents, last activity, cost), what a broken base holds, and who has the checks slot, with the totals (a cost that is unavailable is counted apart, never as $0). `--all` adds the jobs finished in the last 24 hours (at most 30 per repository), `--repo` shows one repository, `--json` prints one JSON line (`schema`, `index`, `repositories`, `waiting`, `active`, `held`, `finished`, `checks`, `totals`; never a path, `sha`, `key` or `command`), `--watch` redraws in place every 2 seconds on a terminal until `q` or Ctrl+C, and restores the terminal on exit (not with `--json`; an unavailable index shows as an Index box in the watch, and the next refresh tries again, while without `--watch` it is one stderr line and exit 1). Long next commands wrap at spaces, so they are never cut. See the example below. "possibly stuck" is a heuristic: nothing records a heartbeat, so a job with an agent running whose last recorded activity (its `updated` or the entry to its stage) is older than `--stale` minutes (30 by default, 1 to 1440) is marked; a long build or a job that waits for overlapping files can be marked too. Exit 0 the view was shown, 1 the index is unavailable or `--repo` is not in it, 2 wrong use |
| `eminzo sync --dry-run [--job <ref>]` | shows, without sending anything and without the network, the `job.snapshot` v1 event of each job of this machine's index (`~/.eminzo/index.sqlite`, read-only; the `title` column is never read) and validates each one against the contract the engine pins (`factory/lib/contracts/`, a copy of `bqsistemas/eminzo-ai-dashboard` at a fixed commit). Never leaves the machine: titles, notes, lane reasons, the texts of `person_merge`, `approval_inconclusive`, `base_check` and `base_wait`, `rework`, worktrees, ports, checkouts, branches, paths and the hostname; `person_merge` goes as a yes/no. What does go up about the gate: `gate_runs` (the last 30 runs: round, attempt, `gate`/`merge`, result, duration in ms, load per core, flaky, timed out, when) and `tests` (test files added and changed, lines added; per repository in `repos[].tests`), counts, durations, booleans and a timestamp: no titles, paths or names beyond the repository names the event already carries; a value that does not fit the contract is left out instead of costing the whole sync. stdout is one JSON array with the snapshots that validate; stderr has one line per skipped job (a repository that is not a GitHub `owner/name`, no issue or `updated`, a folder that cannot be read) and per invalid snapshot (its key and the field paths, never values) plus a summary. `<ref>` is `<owner>/<name>#<issue>` (any repository of the index) or `#<issue>` / `<issue>` (the repository of the current folder); a job id is not accepted. Exit 0 when nothing is invalid, 1 when a snapshot is invalid, the index is unavailable (`off`, `missing`, `no-sqlite`, `busy`, `schema` or `error`) or `--job` finds nothing, 2 for wrong use. It never sends anything, even when the computer is paired |
| `eminzo sync login [--json] [--url <address>]` | pairs this computer with a workspace of the Eminzo web (the cloud or a self-hosted one), which you name in `sync.url`, or for this login only with `--url <address>` (the same rules; with `--url` no `sync.url` is read, so a missing or wrong one does not matter, and a wrong address refuses with exit 1): `{ "sync": { "url": "https://<your web>" } }` in `factory/config.local.json` (wins) or in `~/.eminzo/config.json`; a `sync` key in the team's `factory/config.json` is never used. The URL must be `https://` (`http://` only for `localhost`, `127.0.0.1` or `::1`), with no user, password, query or fragment; a base path is allowed. There is no default URL: without one, or with a wrong one, it refuses and sends nothing. It shows a code and a link (`<verification_uri>?code=<code>`; the computer's name suggested to the web is its hostname, which you can change when you approve) and waits until someone approves it in the web or in the desktop. The credential goes only to the system's secure store: macOS Keychain (`security`), Linux libsecret (`secret-tool`, with a running secret service) or Windows Credential Manager (PowerShell); there is no fallback file, so without one of those it refuses and names what is missing. The pairing (base URL, workspace, instance, no secret) is kept in `~/.eminzo/sync.json` (mode 0600). A computer can be paired with several workspaces, on one web or several. A login that ends paired makes its workspace the active one (see `eminzo sync use`). Pairing (again) starts a backfill: every job of the registered repositories that goes to that workspace is pending for it. `login` sends no job. `--json` prints one JSON line per event: `{"status":"pending","user_code","verification_uri","verification_uri_complete","expires_in","interval"}` first, then `{"status":"paired","workspace_id","instance_id"}` or `{"status":"error","error":"<code>"}` (`invalid_address` when `--url` is not a valid address, before any request). Exit 0 paired, 1 refused, rejected, failed or expired, 2 for wrong use |
| `eminzo sync forget <address> [--json]` | removes from this computer the pairings of one web (`<address>` is its base URL, checked like `sync.url`; a trailing slash does not matter), so a web that moved or no longer exists stops failing `eminzo sync`. Local only: it never calls the network. It removes every pairing at that address, revoked or not (an `active` workspace that was one of them goes away), deletes each one's credential from the secure store, and releases the jobs marked with those workspaces (their rows leave `sync_destination` and `sync_confirmed`), unless another pairing still has that workspace id; the released jobs go to the active workspace on the next `eminzo sync`. If the secure store is missing or does not answer, the pairings are still removed and the credential stays there, unused (`credentials_kept`); if the job index is unavailable, `released` is null. Without `--json` it prints one line, `sync forget: removed <url> (<slug>, ...); <n> jobs released`. `--json` prints one object: `{ "removed": [{ "url", "workspace_id", "slug" }], "released": <number> \| null, "credentials_kept": <bool>, "error": null \| "not_paired" \| "invalid_address" \| "invalid_pairing_file" }` (`invalid_pairing_file`: `~/.eminzo/sync.json` cannot be read); on an error `removed` is empty, `sync.json` is not changed and the exit is 1. Exit 2 for wrong use (not exactly one address) |
| `eminzo sync use [<workspace>]` | chooses the active workspace: the one this computer's work goes to. Each job goes to one workspace only, never to two: the workspace active when the job is first saved (with the save hook on), if its repository is already registered or pending there; otherwise the active one when it is first sent (only if registered there; its mark is written before the batch is sent). A mark does not move when you switch workspaces: the only ways it goes are `eminzo sync forget` (it releases the marks of the workspaces it removes) and an orphan mark, one that names a workspace no pairing of `sync.json` has any more (a revoked pairing still counts, so its marks hold); an orphan mark is treated as no mark and the job takes the active workspace on its next send. The mark is kept in the job index (table `sync_destination`), so switching workspaces in the middle of a job does not move it; new jobs go to the new active one. `<workspace>` is a pairing's workspace id or its slug (any case; the slug is known only after the web was read once, by `eminzo sync` or `status`). Without it, it prints the active one. It is local: it reads and writes only `~/.eminzo/sync.json` (key `active`), with no network and without the secure store. The active workspace is the one `use` or the last `eminzo sync login` set; with no such one, the only pairing that is not revoked. With several pairings and none active (paired with two before this command existed, or the active one was revoked), jobs without a mark stay on this computer until you run `use`, and `eminzo sync` says so. stdout is one JSON object: `{ "active": { "url", "workspace_id", "slug" } \| null, "needs_use", "error": null \| "not_paired" \| "unknown" \| "revoked" \| "ambiguous" }`; on an error `sync.json` is not changed and stderr has one line (never the argument). An older eminzo that rewrites `sync.json` drops `active`. Exit 0, 1 on an error, 2 for wrong use (more than one argument, an option, a control character or more than 256 characters) |
| `eminzo sync` | sends to every paired workspace the latest `job.snapshot` (the same events as `--dry-run`; the destination never travels in it) of each job of this machine's index that goes to that workspace (marked with it, or without a mark when it is the active one: see `eminzo sync use`), whose repository the workspace registered and whose `updated` the workspace has not confirmed yet; a job of another repository never leaves, and a job marked with a workspace that does not take it (not registered there, switched off, or the pairing revoked) stays here and never goes to another. With several pairings and none active it writes one line that asks for `eminzo sync use <workspace>`; that alone does not change the exit code. The work of a repository that waits for an owner or admin (`pending` in the web's answer), was declined (`declined`) or is switched off on this computer (`eminzo sync share --off`) stays here: nothing of it is sent, and nothing already sent, confirmed or in `factory/jobs` is touched. When the workspace registers it later, the next run sends every job of it once, past ones included, with the same `event_id`. The state the web gave each repository is kept in the index (table `sync_repository`). A repository shared from this computer (switch on, registered or pending) whose `related_repos` changed in the `factory/config.json` of its base branch gets the new list in a `POST /v1/sync/repository-requests` before the batches; a resend that fails says so and makes the run exit 1, and the next run tries again. Batches of at most 100 events and 1 MiB; during a backfill they go marked `backfill`, with a 1 s pause between them, so the web serves live work first; the run that leaves the workspace with nothing pending ends the backfill. What the web accepts (or rejects as not registered) is recorded in the index (table `sync_confirmed`) and is not sent again; deleting the index only makes everything pending again, and a resend never duplicates in the web (same `event_id`). 429 (honouring `Retry-After`), 500, 503 and network errors are retried up to 5 times with exponential backoff and jitter; then that workspace stops for this run and its jobs stay pending for the next `eminzo sync`. A 401 means the credential was revoked or the person is no longer a member: the pairing is marked revoked, never asked again, and needs a new `eminzo sync login`. A 404 or a redirect means `sync.url` is wrong. When the secure store is missing or does not answer (locked, no desktop session) it says so and the jobs stay pending; only a credential that is not in the store asks for a new `eminzo sync login`. A job that cannot be sent is reported only when its repository is registered in a paired workspace. Exit 0 when no workspace failed, 1 when the computer is not paired, the index is unavailable or a workspace failed |
| (each job save) | the engine also sends by itself: after any command that saves a job (a stage change, a close as merged or rejected, `job <id> sync` with a new cost, an approval, a PR recorded, `job new`), it marks the saved job with the active workspace the first time it saves it with one (the mark does not move afterwards except as `eminzo sync forget` or an orphan mark says; nothing without an active workspace), then one attempt sends what is pending of every job to each paired workspace that is not revoked, each job only to its own workspace, through the same path as `eminzo sync` (only registered repositories, never one that waits, was declined or is switched off, the same snapshot, a 401 revokes; it never sends a repository request, not even a changed `related_repos`). It is bounded: at most 3 s in all (the secure store included), one try per request (no retries, no `Retry-After` wait) and one batch per workspace, the most recently updated jobs first; what does not fit, or a long backfill, stays pending for the next save or `eminzo sync`, which is still the full send. It never changes the command's exit code, stdout or `job.json`; it prints nothing unless a send was tried and failed (or a 401 revoked the pairing): then one `sync:` line on stderr, never the credential. Without a pairing it does nothing. `EMINZO_SYNC_ON_SAVE=off` turns it off; under the Node test runner it runs only with `EMINZO_SYNC_ON_SAVE=on` (tests that set it must also set a temporary `HOME` and `EMINZO_INDEX_PATH`) |
| `eminzo sync status` | the pairings as one JSON object on stdout, for the desktop: `{ "paired", "active": { "url", "workspace_id", "slug" } \| null, "needs_use", "workspaces": [{ "url", "workspace", "person", "instance_id", "revoked", "reachable", "pending", "backfill", "waiting", "repositories": [{ "repo", "state", "switch", "waiting" }], "active", "marked" }] }`. `needs_use` is true when there are several pairings and none is active. Per workspace, `active` says whether it is the active one and `marked` counts the jobs marked with it that it has not confirmed, whatever the state of the pairing or the repository (null when the index is unavailable). `pending` and `waiting` count only the jobs that go to that workspace. `workspace` and `person` come from the web (the last answer kept when it cannot be reached; null if never read); `pending` is null when the index is unavailable or the web was never read, and leaves out the repositories switched off; a revoked pairing is not asked. `repositories` lists each repository with jobs in the index or a state kept for that workspace: `state` is `registered`, `pending` (waiting for an owner or admin), `declined` or `none` (the states kept in the index when the web does not answer), `switch` is `on`, `off` or null (never set: it sends when registered), `waiting` the jobs not sent of a pending repository that is not switched off (0 for the others). `waiting` of the workspace is their sum (null when the index is unavailable or the pairing is revoked). Never shows a credential. Exit 0, 2 for wrong use |
| `eminzo sync share [--off] <owner/name>...` | asks the active workspace (the one `eminzo sync use` or the last login set; the only one when there is one) for each repository (a member: the request waits for an owner or admin) or shares it (an owner or admin), with one `POST /v1/sync/repository-requests` per repository and the instance credential. The body has only `repository` and `related`: the `owner/name` of the `related_repos` in the `factory/config.json` committed on the base branch of the repository's checkout on this computer (the `base` ref of its config, read with `git show`, no fetch; lower case, no duplicates, at most 20), never a description, a path, a host or anything of `config.local.json`. Without a checkout in the index, a readable ref or a file whose `repo` is that repository, it goes without `related` and the output says `related: null`. It switches each repository on (the switch stays on even if the request fails) and always asks, even for a registered repository. `--off` asks nothing: it switches the repositories off here, so nothing of them is sent until `share` switches them on again. stdout is one JSON object: `{ "paired", "error": null \| "not_paired" \| "several_pairings", "workspace": { "id", "slug" } \| null, "results": [{ "repo", "switch", "status", "error", "related", "product", "stays", "suggestions" }] }`; `status` is `registered`, `pending` or `already_registered` (200 or 201), `off`, `not_now` (any 409: declined recently, too many requests waiting or a full workspace; the web does not say which), `forbidden` (403, a viewer), `revoked` (401: the pairing is marked revoked and the rest are `skipped` without a request) or `failed` (anything else, after the same retries as `eminzo sync`). It refuses, asking nothing, when the computer is not paired, every pairing was revoked or it is paired with more than one workspace and none is active (`several_pairings`: choose one with `eminzo sync use`). stderr has one line per problem, never the credential. Exit 0 when every request got a 200 or 201 (or with `--off`), 1 otherwise, 2 for wrong use |
| `eminzo job summary` | one line per job (issue, stage, cost, time) and the total |
| `eminzo job lessons [--last N] [--dry-run] [--backfill]` | runs the share of the learning records by hand: rebuilds the branch `factory/learnings` and opens or updates its one pull request (a lesson seen in 2 or more jobs enters `## Things the builder gets wrong` of `factory/project.md`, 15 lines at most). `--last N` counts lessons over the last N records, `--dry-run` prints the plan and pushes nothing, `--backfill` first writes records for finished jobs that have none |
| `eminzo job label-prs` | puts `factory:pr` once on the existing pull requests of this repository whose branch is `factory/<job id>` (open, closed and merged; never a fork or `factory/learnings`). Prints how many it labeled; a PR that fails is named on stderr and the rest are still labeled (exit 1); exit 1 also when `gh pr list` fails. Reads at most 1000 pull requests and says when it reached that limit |
| `eminzo job index rebuild` | Rebuilds this repository's rows of the local job index (`~/.eminzo/index.sqlite`, or `EMINZO_INDEX_PATH`; `off` disables it) from the job folders and prints how many jobs it indexed. The index is derived data: `factory/jobs` stays the source of truth. `eminzo job index status` prints its path, schema version, change counter and job count |
| `eminzo job metrics [--last N] [--json]` | over the last N jobs (default 20): the `GATE: PASS` rate in round 1 and rounds per job (median), both over finished jobs only (`merged` or `rejected`), the `CHANGES` rate per lens, minutes per kind of work (from `time_by_kind` when a job has it) and repeated lessons, plus the team's jobs from the records merged into the base branch (a merged record with no `round 1: FAIL` line counts as a round-1 gate pass; per-lens rates and minutes stay local; the dashboard shows local jobs only); `--json` prints the same as JSON. The dashboard shows it as a collapsible table (`board.json` carries it as `metrics`) |
| `eminzo job metrics delivery [--days <n> \| --from <date>] [--to <date>] [--weeks <n>] [--json]` | the delivery metrics (DORA), cost and work in progress of a period, from the jobs on this machine only (never GitHub): deployments per week, change lead time, failures caused by a broken base branch and their recovery, change fail rate, rework rate, first-pass rate, cost (jobs without cost data are counted apart, never as 0) and the jobs in progress now. The period is the last 30 days by default (`--days` 1 to 365, or `--from` and `--to`, a date alone meaning the whole local day), with the period before it and `--weeks` weekly blocks (default 4, 0 to 12). `--json` prints one line of JSON (schema 1); without it, a short summary. Invalid arguments exit 2. Ask Eminzo reads the same numbers with the `delivery_metrics` tool |
| `eminzo job config [<key>]` | the effective configuration, and whether each key comes from `config.json` or `config.local.json` |
| `eminzo capabilities [on\|off <names>] [--repo] [--json]` | the switches (Clarify, CodeGraph, Engram): on or off, installed or not, and the layer that set each (`default`, `machine`, `repo`); `on`/`off` writes `~/.eminzo/config.json`, `--repo` writes this repository's `factory/config.local.json`; `on` for a tool that is not installed changes nothing and prints `eminzo install --with <tool>` |
| `eminzo job capabilities [--json]` | each capability switch and the layer that set it (`default`, `home`, `team`, `local`); a read, nothing is written |
| `eminzo profile <job-id>` | where the builder's time went in a job (checks, waits, git, other) from its Claude transcripts; stored in `job.json` and shown on the dashboard's build stage. A repository adds its own check commands in `config.json` `profile.patterns` (`{ "check": ["run e2e"] }`) |
| `eminzo selfcheck <job-id>` | what the builder runs before `STATUS: READY`: no protected test changed and nothing is uncommitted (exit 1 names each problem otherwise). Warnings, never failing: a `[test]` `AC-n` with no test in the diff (see "How each criterion is verified" in `docs/how-a-round-runs.md`), a missing or incomplete `plan.md`, a stale Module map. Prints `selfcheck: ok` when there is no problem |
| `eminzo nudge <job-id> [--full]` | a manual command (no agent runs it; the full checks run only in the gate): runs the repository's `factory/checks.sh` for a job: focused by default (only what the change touches, when `checks.sh` reads `FACTORY_CHECK_MODE`; see How a round runs), `--full` runs everything; the gate and the merge run the job's scope (`FACTORY_BASE`, `FACTORY_HEAD`), which is everything for a `checks.sh` that ignores them |
| `eminzo show roles/<role>.md` | prints a role the agents follow (`intake`, `spec-writer`, `builder`, `review-code`, `review-ui`, `review-ux`, `review-security`, `approver`) |
| `eminzo --version`, `eminzo help` | the version, and every command |

### `eminzo status` output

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

## How a round runs

Focused and full checks, the builder's plan and self-check, the optional review policy, proof for blockers and the Factory record in the pull request are described in [How a round runs](https://github.com/bqsistemas/eminzo-ai-factory/blob/main/docs/how-a-round-runs.md).

## How it works

The skill and agents call the engine as `eminzo job`, `eminzo gate`, `eminzo approve` and so on. It
always works on the repository of the current directory (a job worktree resolves to its main
checkout), so one installed engine serves every repository. Jobs, the board, the configuration and
the worktrees stay in each repository.

## Version pin

`factory/config.json` `"engine"` is a range (`1.2.3`, `1.2.x`, `1.x`, `^1.2.3`, `~1.2.3`,
`>=1.2.3 <2.0.0`). An engine outside it refuses to run, so every developer of the repository judges
jobs with the same rules. A repository that commits its own engine (a desktop install, or the
engine's source repository) keeps running that engine; `eminzo` hands the command to it.

## Other commands

```
eminzo show roles/<role>.md | skill/<file>.md | templates/<file>   print a role, skill reference or template of the engine
eminzo dashboard [port]                          the dashboard for the current repository
eminzo mcp [--help]                              read-only factory tools for agents (MCP on stdin/stdout)
eminzo --version | help
```

`eminzo doctor`, `eminzo enable` and `eminzo pin` also take `--json` (see below).

## Machine-readable output

`eminzo status --json` prints one JSON line: `{ schema: 1, generated_at, stale_minutes, index: { available } | { available: false, reason, action }, repositories: [{ repository, base_branch }], waiting, active, held, finished (only with --all), checks: { state, holder? }, totals: { jobs, cost_usd, cost_unavailable } }`. Exit 1 when the index is unavailable (the line is still printed).

`eminzo doctor --json` and `eminzo enable --json` print one JSON object on stdout (nothing else),
for tools such as the Eminzo desktop app. The exit status is the same as without `--json`.

`eminzo doctor --json`:

```json
{
  "version": "0.1.0",
  "ok": true,
  "checks": [{ "id": "node", "level": "ok", "name": "node", "detail": "23.9.0" }],
  "repository": { "root": "/path/to/repo", "enabled": true, "committedEngine": false, "engine": "0.1.x", "engineOk": true, "setup": false }
}
```

- Additive since the standalone install: `report` is `{ summary: { ok, warn, error, info }, checks: [{ id, status, group, label, fix }] }`,
  with `status` `ok`, `warn`, `error` or `info` (`info` is `ok` in `level`), the section `group` and the `fix` command of
  every check that is not ok. `checks[]` itself is unchanged; checks were added (`node_launcher`, `gh_scopes`,
  `runtime_claude`, `runtime_codex`, `cli_copy`, `launcher`, `path_bin`, `shadow`, `mcp_claude`, `mcp_codex`).
- `checks[].id` is stable: `node`, `sqlite`, `git`, `gh`, `path`, `adapters`, `repository` (only when the
  repository is not enabled), `engine`, `setup`. `level` is `ok`, `warn` or `fail`; `ok` is false when
  any check fails.
- `repository` is `null` outside a git repository; `engine` is the range in `factory/config.json`.
- The `engine` check (except for a repository that commits its own engine) also has `installed` (this eminzo),
  `range` (the pinned range, `null` when there is none), `direction` (`ok`: the range is satisfied; `none`: no
  `engine` in the config; `invalid`: the range does not parse; `repository-behind`: installed is above every
  version the range accepts, so the fix is `eminzo pin`; `cli-behind`: installed is below it; `other`: anything
  else, such as a prerelease) and `suggested` (the installed `MAJOR.MINOR.x`, or `MAJOR.x`
  from major 1: what `eminzo pin` proposes).

`eminzo pin --json` (the pull request goes to the branch of `config.base`): `{ "ok": true, "pr_url": "https://github.com/acme/shop/pull/9", "branch": "chore/pin-engine-0.3.x",
"range": "0.3.x", "previous": "0.2.x" }`, or `{ "ok": false, "error": "..." }`.

`eminzo enable --json`:

```json
{ "ok": true, "url": "https://github.com/acme/shop/pull/7", "repo": "acme/shop", "base": "main",
  "branch": "chore/enable-factory", "engine": "0.1.x", "stack": "node",
  "files": ["factory/config.json", "factory/checks.sh", "factory/project.md", ".gitignore", ".claude/settings.json"],
  "kept": [] }
```

- `base` is the branch the pull request goes to: the default branch, or the one named by `--base`.
- With `--dry-run`: the same fields, `"dryRun": true` and no `url`; nothing is written.
- A failed check: `{ "ok": false, "problems": [{ "code": "dirty", "message": "..." }] }` (codes: `not-git`,
  `install-in-progress`, `bad-branch`, `dirty`, `not-default-branch`, `ignored-paths`, `no-remote`,
  `not-github`, `gh-auth`, `node-version`, `no-default-branch`, `empty-repo`).
  `empty-repo` also carries `commands`. With no commit at all it says so and gives the lines that make the first
  one (`[ -e README.md ] || echo "# <name>" > README.md`, add, commit, `git push -u origin <branch>`: an existing
  README.md is never overwritten). With commits here but none on GitHub it says "GitHub has no commits for this
  repository yet: push your branch, then enable the factory." and gives only `git push -u origin <branch>`. The
  remote is asked with `git ls-remote` under a 20 second limit and no prompt. The plain-text output prints them indented after the message.
- Any other refusal or failure: `{ "ok": false, "error": "..." }`.
- A failed git step (`git fetch`, `git ls-remote`, `git commit`, `git push`) that the public guide explains also carries
  `help`: `{ "ok": false, "error": "...", "help": { "topic": "ssh-auth", "url": "https://eminzo.dev/help/commit-signing/#ssh-auth" } }`.
  `error` is unchanged. `topic` is `ssh-auth` (SSH authentication failed: `Permission denied (publickey)`, `Host key
  verification failed`, `sign_and_send_pubkey: signing failed`, `agent refused operation`), `troubleshooting` (commit signing failed: `gpg failed to sign the data`, `gpg: signing failed`,
  `Couldn't sign message`, `Couldn't load public key`, `Load key "...": incorrect passphrase`) or `signing` (reserved: setting up signing without a terminal;
  no error maps to it today, but consumers should accept it). The URLs are stable anchors of the site, the same in both
  languages; with a Spanish locale (the first of `LC_ALL`, `LC_MESSAGES`, `LANG` starting with `es`) they live under
  `https://eminzo.dev/es/help/commit-signing/`. Any other failure has no `help`. The plain-text output prints one more line
  after the error: `help: <url>`.

## Building the package (this repository)

```sh
node cli/build.mjs          # writes cli/dist/ (gitignored); npm pack runs it through prepack
cd cli && npm pack
```

`cli/dist/` holds the engine (this repo's `factory/` without its data or config) and the
generated adapters. The install modules `enable` uses (preflight, stack detection, `.gitignore`
lines) live in `cli/src/installer/`.

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Jhon Barrantes.
