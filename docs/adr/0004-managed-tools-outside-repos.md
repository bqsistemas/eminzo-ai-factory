# 0004. Managed tools live outside the user's repositories

## Status

accepted

Date: 2026-12-18

Enforced by: `test/managed-tools.test.js`

## Context

- CodeGraph (ADR 0002) and Engram (ADR 0003) give Eminzo capabilities it does not have. CodeGraph is an npm package that ships prebuilt native binaries through per-platform optional dependencies (pinned by sha512 in its lockfile; nothing is compiled); Engram is a Go binary per platform, with a `checksums.txt` on each GitHub release.
- The engine and the CLI have no runtime dependencies (`factory/project.md`), and `@eminzo/factory` declares none. A runtime or optional npm dependency would break that rule, download for everyone, and still not cover Engram.
- Every change that needs a file in a user's repository costs one pull request per repository. Today `eminzo enable` writes only the repository's own files (`factory/config.json`, `factory/checks.sh`, `factory/project.md`, `.gitignore`, `.claude/settings.json`) and no engine code.
- `~/.eminzo/` already holds this machine's state: `install.json`, `index.sqlite`, `checks.lock`, `sync.json` and `config.json` (today only `sync.url`).
- A tool found on the `PATH` can be any version, so machines drift, and it may share data with the person's own use of it.

## Decision

Eminzo installs, pins and runs third-party tools itself, outside the user's repositories, and new capabilities add nothing to those repositories.

- A manifest shipped in the CLI lists each tool: name, pinned version, source and integrity. npm tools install with `npm ci` from a lockfile shipped in the CLI; binary tools download their platform's archive from the pinned GitHub release and check its sha256 against the manifest before unpacking.
- Tools live in `~/.eminzo/tools/<name>/<version>/`, and their data under `~/.eminzo/` too.
- The engine runs a tool by absolute path from that folder, never from the `PATH`, with the environment its ADR requires.
- `eminzo install` installs the selected tools. On a terminal (TTY) it opens a full-screen installer (TUI) in four steps: Welcome (what will be installed and an environment check), Runtimes (Claude Code and Codex, the detected ones pre-checked, at least one required), Capabilities (CodeGraph and Engram, both checked: the person unchecks what they do not want; each row installs the tool if needed and turns its capability on, with a short note of what it gives) and Review (exactly what will be written and downloaded); then progress per item (download, checksum, done or failed) and a summary with the next steps. Without a TTY (CI, the desktop app, an agent) it keeps today's text output and takes `--runtimes <list>`, `--with <tools>`, `--no-tools` and `--yes`.
- `eminzo doctor` checks each tool's presence, version and integrity. `eminzo uninstall` removes `~/.eminzo/tools` and never touches a copy the person installed separately.
- Capability switches are read in layers, lowest to highest:
  1. the engine's default (Clarify on, the code index and memory off);
  2. `~/.eminzo/config.json`: this machine, every repository;
  3. `factory/config.json`: the team, optional;
  4. `factory/config.local.json`: the person, one repository, under the rules it has today.

  A repository without the key takes the layers below, so turning a capability on needs no commit.

## Rules

- No runtime dependency is added to `@eminzo/factory`: the engine talks to tools through their command line or a process, never by importing them.
- Every tool version is pinned and verified. Changing a version is a pull request to this repository that updates the manifest and its lockfile.
- Installing or enabling a capability commits nothing to a user's repository: no engine code, no tool, no index, no memory. Local files stay out of commits through `.git/info/exclude` or the gitignored job folder.
- The installer writes the switches: it installs what is checked and turns that capability on, and turns off what is unchecked. It writes the switches to `~/.eminzo/config.json` atomically, merging only `code_index.enabled` and `memory.enabled` and keeping every other key; a re-run starts from the file, and `--yes` keeps what it already chose. A tool that failed to install is not turned on. Clarify is always on by default and is never written by the installer. `eminzo capabilities on|off <clarify|codegraph|engram>` changes a switch later (`--repo` writes `factory/config.local.json` instead), and `on` for a tool that is not installed changes nothing and prints the install command.
- A missing or broken tool never fails a job: the job goes on without that capability and records it.
- No tool is downloaded during a job; only `eminzo install` uses the network for tools.
- Without a terminal nothing is downloaded unless asked: `--with <tools>` or `--yes`. `--yes` means no questions and the defaults: every runtime found on this machine and both tools; `--no-tools` installs none and `--with` picks a subset.
- The TUI restores the terminal on exit and on Ctrl-C, hides the logo when the terminal is narrow, honours `NO_COLOR`, and keeps its logic in pure functions (key to state) that tests cover without a terminal.
- The logo is shipped ready to show: a PNG that iTerm2, WezTerm, Kitty and Ghostty draw as an inline image (never inside tmux or screen, off with `EMINZO_NO_IMAGES=1`), and pre-rendered text (ANSI) for every other terminal. No image library at runtime.

## Consequences

- One mechanism for npm and binary tools, and one place to audit what Eminzo runs.
- Eminzo maintains download, verification and extraction code (Node built-ins and the system's archive tool) and the TUI, which is new: no interactive terminal code exists today.
- The desktop app drives the same install through flags, without a TTY, and shows each tool's status.
- `~/.eminzo/config.json` gains capability switches beside `sync`, written by the installer.
- The TUI is built in its own step of the roadmap, right after the managed-tool installer and before CodeGraph step 1.

## Alternatives considered

- Runtime or optional npm dependencies: they break the no-runtime-dependency rule, download for everyone and do not cover Engram's binary.
- Whatever version is on the `PATH`: versions drift between machines and data is shared with personal use.
- Switches only in `factory/config.json`: one pull request per repository to turn a capability on.
- Plain prompts instead of a TUI: simpler, but installing is the first experience of Eminzo; plain output stays for runs without a TTY.

Related: ADR 0002, ADR 0003.
