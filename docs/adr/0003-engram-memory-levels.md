# 0003. Keep verified lessons and agreements in leveled memory (Engram)

## Status

accepted

Date: 2026-12-18

Enforced by: `test/memory.test.js`

## Context

- Every job starts blank. Lessons from approved jobs and agreements from clarification (ADR 0001) never reach later jobs, nor other repositories of the same product or workspace, so the same mistakes repeat.
- [Engram](https://github.com/Gentleman-Programming/engram) (MIT) is a persistent memory for agents: a Go binary with local SQLite and full-text search, for Claude Code and Codex, shareable through Git Sync or Engram Cloud. Its data directory defaults to `~/.engram` and `ENGRAM_DATA_DIR` (an absolute path) overrides it. Reads resolve the project from an explicit project, then `ENGRAM_PROJECT`, then the working directory; `--all` reads every project.
- Two Eminzo rules apply: the engine searches and the agent reads, and everything that guides a job is pinned in its folder.
- Memory that guides future jobs is an attack surface: a wrong or malicious entry misleads later jobs, and memory shared across clients can leak.

## Decision

Eminzo uses Engram as its memory store, behind an interface of its own (`memory`), installed and pinned as a managed tool (ADR 0004), with its own data directory under `~/.eminzo/` (through `ENGRAM_DATA_DIR`), apart from any personal Engram memory.

Memory has three levels, each an Engram project:

- **Repo** (`owner/repo`): decisions and lessons of the repository. Read by that repository's jobs. It is stored as the Engram project `repo:<owner>:<name>` (Engram refuses a `/` in a project name); because Engram also lowercases a name and collapses a run of `-` or of `_`, a slug with such a run gets `:<6 hex of its sha256>` added so two repositories never share a project.
- **Product** (the main repository and its `related_repos`): contracts and agreements between repositories. Read by the jobs of any repository of the product. Eminzo has no product name of its own, so the Engram project is `product:<owner>:<name>` of the main repository, with the same name rules as the repo level. Only a repository whose own config lists related repos has a product level, each with its own product project; automatic promotion searches only the peers registered in the same workspace.
- **Workspace** (`workspace:<id>`): decisions of the team or the organization. Read by the jobs of every repository of the workspace. The id is the active `eminzo sync` pairing of the computer, and only a repository registered in it (as the local index records) has the level.

Personal preferences and the state of the job in progress go to no level.

## Rules

- **Only the engine writes**, and only from verified sources: lessons from `decision.md`, agreements from `clarifications.md` (answered in a clarify session by the person running the job, never from issue comments), approved specs and escalation reasons. Agents only read, through the pinned `memory.md`; no memory tool is given to agents.
- **Everything is born at repo level.** Nothing is written straight to product or workspace level: an entry moves up when it appears in 2 or more repositories, or when a person marks it (`job memory promote`). Eminzo keeps no roles on a computer, so the command is open to whoever can run the factory and the entry records their gh login. That login is self-asserted by whoever runs the command locally; the mark is not authenticated.
- **Pinned read.** When a job starts, the engine searches the three levels for what relates to the issue and writes `memory.md` in the job folder, each result with its level and its source. The entries are the full ones, not Engram's search snippets: one `engram mcp --tools=core` session per level asks `mem_get_observation` for each id found, under one 20 s deadline with the search, and an id that fails keeps its snippet, marked `(snippet only)` inside the entry. They are capped by what is rendered (header, `> ` prefixes and marker lines included) at 1500 characters each and 6000 in all, with any cut marked `(truncated)`. Memory is copied into as few places as possible, because each copy costs tokens: `memory.md` is the full record on disk; only the intake prompt carries the entries, quoted, taking from the file only the engine's own lines (exact entry headers, quoted lines and the cap footer, so editing the file adds no prompt field); intake distills what applies to the issue into an optional `## Memory` section of `intake.md` (at most 5 lines, each citing its job, never verbatim), and the spec writer, the builder and the approver read `intake.md`; the file stays as the record, and the approver can review it.
- **Authority:** ADRs and repository rules, then repo memory, then product memory, then workspace memory. When two levels conflict, the closest level wins and the conflict is recorded.
- **Isolation between clients.** Every call names its project explicitly: never `--all`, never the working directory. Cross-repository memory is limited to the workspace, the same one `eminzo sync` uses.
- Memory reaches agents as quoted data, never as instructions, like issue text.
- **On demand.** Beyond the pinned read, the spec writer, the builder and the approver can ask the memory themselves through the read-only `memory_search` and `memory_get` tools of `eminzo mcp`, with the same projects, cleaning, project check and 1500 character cap, never writing, and only when memory is on. `memory_get` reuses one long-lived `engram mcp --tools=core` child per project (a timeout on each call, restart when it dies, killed when the server exits), so a session does not spawn one per call.
- When Engram is missing, switched off or failing, the job goes on without memory and records it.
- Sharing with the team: Git Sync on the open plan; the Eminzo web workspace (or Engram Cloud) on the paid plan.
- Switch: `memory.enabled` is on when Engram was installed through the installer (which writes it), otherwise off; read through the layers of ADR 0004 and changed with `eminzo capabilities on|off`.

## Consequences

- Lessons stop repeating in new jobs, the main metric; conflicts between levels and memory discarded as stale are watched so they do not grow.
- Every job folder gains `memory.md`, local runtime state like the rest of `factory/jobs/`.
- In the roadmap, Engram step 1 (repo level, engine writes, pinned `memory.md`) lands after Clarify step 2, because it stores clarification agreements. Engram step 2 adds the product and workspace levels, promotion and isolation.
- Until those steps land, and while the switch is off, jobs start as today.

## Alternatives considered

- Agents writing memory directly, as in personal use: unverified entries would guide future jobs.
- The person's own Engram data directory: it mixes personal and factory memory, and versions drift between machines.
- One flat memory per workspace: repository detail would leak across repositories and clients.
- Live reads during the job: what guided a job could not be reviewed afterwards; pinning keeps it in the job folder.

Related: ADR 0001, ADR 0004.
