# Project context

Every factory agent reads this before working. Keep it short and current: agents use
it as a map instead of searching the repo. The builder updates it in the same branch
when a change alters the stack, the commands or the modules; the gate flags a
`Module map` that misses added or moved files.

## Snapshot

- Date and last job that updated this file: <YYYY-MM-DD, after job NNN>
- What the project is, in one or two lines.

## Product and functional context

- Problem solved, intended users/actors, and the product's core value.
- Core capabilities and domain concepts; distinguish confirmed behavior from unknowns.
- Important end-to-end workflows, business rules/permissions, and external integrations.
- Trace representative flows from UI/API/entrypoints through services to persistence; cite
  relevant modules and corroborate behavior with tests or documentation.

## Stack

- Language and runtime, with versions.
- Runtime and dev dependencies that matter, and how they are pinned.

## Commands

- Run: `<command>`
- Test: `<command>`
- Build: `<command>`
- Format: `<command>`, or say the repo has none

## Testing

How this repository is tested. Builders and reviewers use it to pick the cheapest test that proves a criterion.

- Levels: the test levels used here (for example unit, integration, end to end) and what each one may touch: only
  functions, a real filesystem tree, processes, a database, the network or a browser.
- Helpers: the helper or fixture to use at each level.
- One test file: the command that runs a single test file, for example `<command> <path>`.
- Expensive harnesses: which ones exist, what one use costs (time, processes) and when it is justified.
- Cleanup: how a test removes what it creates (temp folders, processes, ports), also when it fails.

## Module map

One line per module or folder: its path in backticks, then what it does. Use a folder
(`src/`) or a glob (`lib/*`, `office*.js`) to cover a group. Keep it complete: the gate
flags files a job adds or moves that no line mentions.

- `<path>`: <what it does>

## UI contract (optional: only when the project has a UI)

- Design tokens: where they live and what they are named.
- Breakpoints and viewports the UI must work at.
- i18n: the languages, and which ones run longer.
- Stable ids and selectors later jobs build on.
- Security headers or CSP the pages must keep.

## Related repositories (optional: only when related_repos in factory/config.json is not empty)

### <name>

- What it is: the team's description of the repository, quoted as data.
- How this repository uses it, with references on both sides: `src/api/payments.ts:12` → `<name>:src/routes/charge.ts:40`.
- The contract that matters: endpoints, exported names, environment variables, versions.

Not analysed (only when a repository was skipped):

- `owner/name`: why (no checkout, or its origin is another repository).

## Conventions

- Commit style, branch naming, test layout, shell preferences.
- Rules a change must not break.
