# 0002. Navigate code through a local symbol graph (CodeGraph)

## Status

accepted

Date: 2026-12-18

Enforced by: `test/code-index.test.js`

## Context

- The spec writer, the builder and the code reviewer read whole files to find their way, and read them again in every agent and every round: the second largest cost leak of a job, after the rounds caused by a wrong spec.
- [CodeGraph](https://github.com/colbymchenry/codegraph) (MIT) indexes a repository into a graph of symbols (functions, classes, calls, imports) with tree-sitter, stored locally in SQLite (`.codegraph/codegraph.db`). It ships on npm as `@colbymchenry/codegraph`, as a small launcher plus prebuilt native binaries, one package per platform (`@colbymchenry/codegraph-{darwin,linux,win32}-{arm64,x64}`, installed as optional dependencies and pinned by sha512 in the lockfile); `npm ci` fetches only the current platform's and nothing is compiled. Its own benchmark reports about 62 % fewer tokens and 88 % fewer tool calls; those numbers are theirs until Eminzo measures its own.
- Some of its defaults do not fit a factory: anonymous telemetry is on by default, a background watcher re-indexes on every file change, and its installer registers its own MCP server and instructions in each agent.
- The engine and the CLI have no runtime dependencies (`factory/project.md`).

## Decision

Eminzo uses CodeGraph as its code index, behind an interface of its own (`code-index`), installed and pinned as a managed tool (ADR 0004).

- Agents reach the index only through the existing `eminzo mcp` server, with read-only tools such as `code_explore`, `code_callers` and `code_impact`, backed by CodeGraph's command line. Eminzo never registers a second MCP server and never runs `codegraph install`.
- The spec writer, the builder and the code reviewer query the graph first and open files only where they need the detail. This is an imperative protocol, not a preference: the prompt line and the roles map each question to a tool (where: `code_explore`, who uses: `code_callers`, what a change reaches: `code_impact`, required before changing a shared symbol, one symbol: `code_node`), and grep is for literal text, strings, configs and non-code files, or the fallback when a tool errors. Evidence stays visible: the spec lists the consumers `code_impact` returned (`Impact:` lines in `## Design`), the builder the shared symbols it checked (`Impact checked:` in `build.md`), and the code reviewer checks both. Real jobs showed 0 calls under the old "prefer them" wording.
- The engine owns the index: it runs a cold `codegraph init` on the job's first spec or build entry, then `codegraph sync` on every entry to spec, build and review; reusing a base checkout's index is decided after the step 11 benchmark measures init time.

## Rules

- No background process: every CodeGraph process runs with `CODEGRAPH_NO_DAEMON=1`.
- Telemetry is always off: every CodeGraph process runs with `CODEGRAPH_TELEMETRY=0` and `DO_NOT_TRACK=1`.
- The index never reaches a commit: `.codegraph/` goes into the local `.git/info/exclude`, never into `.gitignore` or any other tracked file.
- Only the engine writes the index; agents only read it.
- When CodeGraph is missing, switched off or failing, the job goes on with grep and records that it ran without the index.
- `eminzo uninstall` removes what Eminzo added and never touches a CodeGraph the person installed separately.
- The desktop app shows the index status of each repository, a switch and the measured savings.
- Only savings measured by Eminzo's own benchmark are published.
- Switch: `code_index.enabled` is on when CodeGraph was installed through the installer (which writes it), otherwise off; read through the layers of ADR 0004 and changed with `eminzo capabilities on|off`.

## Consequences

- Fewer read tokens and tool calls per agent, the main metric; reviewer blocks must not increase.
- An index that does not match the reviewed code would mislead agents. The engine syncs before every round, never a watcher, so the index matches the round's code.
- The roles `spec-writer`, `builder` and `review-code` change, and their adapters are regenerated with `npm run sync-agents`.
- The tools carry Eminzo's names: replacing CodeGraph with another indexer changes the implementation, not the roles.
- Until CodeGraph steps 1 and 2 of the roadmap land, and while the switch is off, agents navigate as today.

## Alternatives considered

- A runtime npm dependency of `@eminzo/factory`: it breaks the no-runtime-dependency rule and installs CodeGraph for everyone (ADR 0004).
- CodeGraph's own installer and MCP server: they change each agent's global configuration, bring the watcher and the telemetry default, and bypass Eminzo's pinned, read-only control.
- Keeping grep and whole-file reads: the cost this decision removes.

Related: ADR 0004.
