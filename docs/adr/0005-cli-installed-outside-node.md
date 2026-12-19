# 0005. The CLI is installed outside Node's folders

## Status

accepted

Date: 2026-12-19

Enforced by: `test/cli-self-install.test.js`

## Context

- `npm i -g @eminzo/factory` puts the CLI in the global folder of the Node that is active at that moment. nvm keeps one global folder per Node version, so switching or installing a Node makes `eminzo` disappear from the PATH.
- `eminzo install` registered the MCP server in Claude Code and Codex as the bare command `eminzo`, resolved through the PATH of whatever starts it. When `eminzo` vanished, the MCP server stopped working and nothing said so.
- The skills and agents call `eminzo show`, `eminzo job` and the other engine commands the same way, through the PATH.
- Other tools solve this with a folder of their own and a thin command in it: `~/.cargo/bin` (rustup), `~/.volta/bin` (Volta). The CLI has no runtime dependencies (ADR 0004), so it can be copied as it is.
- A self-contained binary (Node's single executable applications, or Bun) would remove the Node requirement, but it is a larger change: native modules, signing, one build per platform.

## Decision

The CLI installs itself once, in a folder that does not depend on the active Node, and runs through a launcher.

- `eminzo install`, run from any npm global copy, copies its own package (`bin`, `src`, `dist`, `tools`, `assets`, `package.json`) to `~/.eminzo/cli/<version>/`. It stages the copy next to the final folder, renames it into place and writes `~/.eminzo/cli/current.json` last, the pattern of the managed tools. `current.json` records the version, the entry file, the sha256 of that entry file, the absolute path and version of the Node that ran the install, and the previous version.
- The current version and the one before it are kept; older ones are pruned. Running the same version again changes nothing unless `--force`; it repairs a recorded Node that is gone or a copy whose entry no longer matches its hash.
- `~/.eminzo/bin/eminzo` is a POSIX sh launcher (mode 0755, written atomically; `eminzo.cmd` on Windows). It reads `current.json` on every run and picks a Node in this order: the recorded absolute path, if it still exists and is 22.13 or newer; else `node` on the PATH, if it is 22.13 or newer; else it prints `eminzo needs Node 22.13 or newer; found X at Y` (or `found none`) to stderr and exits 1. It then runs `exec node <entry> "$@"`, so arguments, standard streams, the exit code and signals pass through untouched. The version check is one `node -p` call. The Windows launcher bakes the entry and the recorded Node in, and is rewritten with each install.
- The MCP server is registered with the launcher's absolute path (`claude mcp add --scope user eminzo -- ~/.eminzo/bin/eminzo mcp`, and the Codex equivalent), only for the selected runtimes. A bare `eminzo` registration that Eminzo owns (recorded in `install.json`) is migrated to the absolute path with the tool's own remove and add commands; one the person added by hand, and any other server (`eminzo-web`, project-level servers), is left alone.
- `~/.eminzo/bin` goes on the PATH through a marked block (`# >>> eminzo >>>` ... `# <<< eminzo <<<`) in the rc file of the person's shell: `~/.zshrc` for zsh, `~/.bashrc` (and `~/.bash_profile` on macOS when it exists) for bash, `~/.config/fish/conf.d/eminzo.fish` for fish. The block adds the folder once however many times it is sourced, the write is atomic and keeps the file's mode, and a symlinked rc is written through its target. On a terminal the Review step of the installer offers it, checked when the folder is not on the PATH yet and showing which file will change. Without a terminal, or with `--yes`, no rc file is touched unless `--path` is given; the exact line is printed instead. `--no-path` skips the offer.
- `eminzo uninstall` removes the marked block from every rc file it could be in, `~/.eminzo/bin` and `~/.eminzo/cli`, unregisters the MCP servers Eminzo registered, and keeps the person's data (`config.json`, `index.sqlite`, `sync.json`, memory).
- `eminzo doctor` checks all of it: the active Node and the launcher's recorded one against 22.13, the CLI copy and its hash, the launcher (it is run with `--version`), the PATH, an npm copy that shadows the launcher, and whether each MCP registration points to something that exists. Every check that is not ok names the command that fixes it.

## Rules

- The launcher never decides anything but which Node runs the entry; it holds no state besides `current.json`.
- `current.json` is written after the version folder is in place, so a launcher never sees a record without its files.
- Only the marked block is ever added to or removed from an rc file. Nothing else in it is read for any other purpose or rewritten.
- The npm global copy keeps working and can be removed after `eminzo install`; `eminzo doctor` warns when it comes first on the PATH.
- No `Node` older than 22.13 is ever used to run the CLI: the launcher refuses it.

## Consequences

- One install works for every Node version on the machine, and the MCP servers no longer depend on the PATH of whatever starts them.
- A new version reaches the launcher only after `eminzo install` runs from that version (an `npm i -g` alone updates the npm copy, not `~/.eminzo/cli`).
- Eminzo writes to a shell rc file for the first time; the block is small, marked and removable, and it is an explicit choice on a terminal.
- A later step can ship a self-contained binary (single executable application or Bun) in the same `~/.eminzo/cli/<version>/` layout and drop the Node requirement; the launcher would then run it directly.

## Alternatives considered

- Keep the bare `eminzo` command: it breaks whenever the active Node changes and fails silently.
- Register the MCP server with an absolute path to the npm global copy: it still moves with every Node version.
- A symlink in `~/.eminzo/bin` to the npm copy: it breaks the same way, and the launcher cannot choose a Node.
- A self-contained binary now: it removes the Node requirement, but it needs a build per platform and signing, so it stays a later step.

Related: ADR 0004.
