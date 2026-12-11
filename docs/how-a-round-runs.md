# How a round runs

What a builder, its reviewers and the approver do in one round, and what each leaves behind. Back to the [README](../README.md).

### Checks: focused and full

The full checks run only in the gate, once per gate attempt (a failed gate is retried within the job's total budget, see below). The builder runs only the test files it wrote or changed and never `factory/checks.sh`, the nudge or the whole suite; when the gate fails, the builder is resumed with its log. `nudge` stays as a manual command a person can run.

On Claude this is enforced: the builder has a `PreToolUse` hook on `Bash` (`guard-tests`) that refuses `factory/checks.sh`, the nudge and the commands listed in `checks.suite_commands` in `factory/config.json` (nothing is guessed from `checks.sh`, so `npm run lint` or `go vet ./...` stay allowed; with no list only `checks.sh` and the nudge are refused, silently). A listed command followed by a non-option argument (a path, a package, a test name) or by a test-selection option (`-k`, `--tests`, `-Dtest`, `-run`, `-t`, `--grep`, ...) is targeted and passes; followed only by other flags (`go test -race ./...`, `npm test -- --coverage`) it is still the full suite. Cheap wrappers (`time`, `nohup`, `command`, `exec`, `env`, `timeout`, a trailing `&`, `bash -lc "..."`) do not hide it. Heredoc bodies (`git commit -F - <<EOF ... EOF`) are data, not commands, and flag order does not matter for a command with several plain words (`mvn test` matches a listed `mvn -B -q test`). Grouping (`(cd x; npm test)`, `{ npm test; }`) is looked through.

Known limits, because the hook is best effort and fails open: backquotes and command substitution inside an argument are not inspected, and an option that takes a value (`--reporter dot`, `-p no:cacheprovider`) counts as a flag followed by a plain word, so the command reads as targeted. The gate still runs the full checks either way.

`eminzo setup` (`factory/bin/init`) and `eminzo enable` write `checks.suite_commands` with the `checks.sh` they generate, from the same stack table as the script (for example `npm test`, `go test ./...`, `python -m pytest`, `cargo test`, `mvn -B -q test`, `./gradlew test`, `bundle exec rspec` and `bundle exec rake test`, or the `run-many` / `turbo run` command of an Nx or Turborepo workspace). They never overwrite an existing value and never touch a hand-written `checks.sh`. A repository installed before this change adds the line by hand, for example `"checks": { "suite_commands": ["npm test"] }`,. Setup only fills the key when it generates `checks.sh`. For a `checks.sh` that already exists, `factory/bin/init checks` (and setup) prints a `suggestion: add "suite_commands": ["npm test"] to "checks" in factory/config.json ...` when the file contains a known full-run test command and the key is missing; it writes neither file, and the team adds the line. This repository already has it. The hook fails open (it prints `guard-tests: not enforced: <why>` and allows) when it cannot decide. Codex has no hooks, so the role text is its only guard.

The engine runs your `factory/checks.sh` with these variables:

| Variable | Value |
|---|---|
| `FACTORY_CHECK_MODE` | `focused` for a manual `nudge <id>`; `full` for `nudge <id> --full`, the gate and the merge |
| `FACTORY_CHANGED_FILES` | in focused mode, a file with one changed path per line (against the merge-base with the job's base) |
| `FACTORY_BASE` | the commit the job's branch left the base at (the merge-base). Set for the gate, the merge and a focused manual `nudge <id>` (not for `--full`, which runs everything), so a `checks.sh` can check only the projects the job touched. Not set for a job that fixes the base (`factory:base-fix`) or when you run `checks.sh` by hand: then everything runs |
| `FACTORY_HEAD` | the commit under test: the tested head for the gate, the merge commit for the merge. Not set for the nudge, which also sees uncommitted files |

The gate report names the first one as `Checks base: <sha>|none`. Values already in the environment are dropped, and each variable is set only from a full commit sha.

- **Ignoring the variables is safe.** A `checks.sh` that ignores them runs everything, as before.
- **The template.** `setup` writes one per stack (`factory/templates/checks/<stack>.sh`: Node, Go, Python, Rust, Ruby, Maven, Gradle) that narrows only when that is reliable and otherwise runs everything. For an Nx or Turborepo workspace it writes `factory/templates/checks/node-affected.sh` instead: `nx affected` or `turbo run --filter=...[base]` over the `lint`, `typecheck` and `test` targets the repo has, using `FACTORY_BASE` and `FACTORY_HEAD`. `factory/bin/init checks` proposes it for an existing `checks.sh` and never overwrites it.
- **The safety net.** The manual nudge reuses nothing: every call runs the checks, and the gate never reads what it writes. The gate and the merge run the job's scope: everything for a `checks.sh` that ignores `FACTORY_BASE`, the affected projects for one that reads it.
- **Priority.** Every checks run the engine launches (the gate, the merge, the base check and a manual nudge) starts as `nice -n <N> sh ...`, so the person's computer stays responsive while a suite runs; the tools `checks.sh` starts inherit the priority and no template changes. `checks.nice` in `factory/config.json` is the niceness: an integer from 0 to 19, default 10, `0` turns it off. A value that is not an integer in that range is ignored (the default applies). On Windows, or where the `nice` command is missing, the checks run exactly as before.
- **Documentation only.** When every path a repository's branch changes (the merge-base with its base up to the tested head, a deleted or renamed file counted under its old and its new path) is documentation, the gate does not run that repository's checks. Its report says `Checks skipped: only documentation changed (<n> files)` and lists the files, still carries `Tested head:`, `Checks inputs:` and `Checks exit code: 0` (so the merge reuses it like any passing gate and a failure of something else, such as an uncommitted file, is never blamed on a red base), and passes unless a protected test changed or something is uncommitted. A job of several repositories decides per repository; the checks slot is not taken when no repository has anything to run. The default documentation is `.md`, `.rst` and `.adoc` at the repository root, anything under `docs/`, and `README.md` / `README.rst` / `README.adoc` at any depth (case-insensitive); markdown elsewhere is often an input of the program (prompts, skills, `.claude/**`, testdata, files code embeds, `content/**` of a site), so a repository whose docs live elsewhere lists them. Never `.txt` (`requirements.txt`), `.mdx` (it compiles as code) or config of any kind (`package.json`, `tsconfig`, YAML, CI files can break a build). `checks.docs_paths` in `factory/config.json` is an array of globs (`*`, `**`, `?`) that **replaces** the default; `[]` turns the skip off, and so does a value that is not an array of non-empty strings. A symlink or submodule in the diff, an empty diff, a job that fixes the base (`factory:base-fix`) and a repository with no way to run tests are never skipped. A repository whose own tests read some of its markdown (prompts, templates, docs a test checks) lists only the files no test reads, or `[]`: this repository lists its historical and process docs only.
- **Flaky checks.** A check that fails and then passes with no code change goes to `build.md` `## Flaky` (`command | error`) instead of being fixed in the job.

### A failed gate does not burn a round

When the gate fails (and the base is not the cause, see below), `job <id> to build` keeps the round: `job.round` does not change and `max_rounds` is not used. The engine counts the retry in `job.gate_retries` and archives the failed run in the same round folder: `round-<n>/checks.md` becomes `gate-fail-<k>.md`, `checks.log` becomes `gate-fail-<k>.log`, `visual.md` becomes `gate-fail-<k>.visual.md`, and `build.md` becomes `build-gate-fail-<k>.md`, so the next `to gate` needs a fresh `build.md` and the next gate writes a fresh `checks.md`. `job <id> prompt` then has a `Gate failed: read round-<n>/gate-fail-<k>.md` line for the builder. `checks.max_gate_retries` (default 3) bounds the retries per job in total, across all its rounds; when they are used up `to build` is refused, naming the key and `to needs-human --note "gate failed <n> times"`. A human rework (`to build` from `needs-human` with a PR) starts a fresh budget. `max_rounds` counts only review rounds. Lane xs retries the gate the same way, inside the lane and within the same budget: a failed gate is not a promotion trigger (a review with `CHANGES`, a blocked builder and an inconclusive approver script still are; a spec deviation in `build.md` makes the script inconclusive), and when the retries are used up the xs job goes to `needs-human` like any job.

### When the base is red

A gate failure is the job's own unless the base branch fails the same checks. After a real `GATE: FAIL` the orchestrator runs `job <id> base`, which checks the tip of the base for the job's own scope (the files it changed, for a `checks.sh` that reads `FACTORY_BASE`) in `.worktrees/.base` and answers:

| Answer | Meaning | What happens |
|---|---|---|
| `own: <reason>` | the failure is the job's: the checks passed and something else failed, the base passes the same checks, the base could not be checked (`UNKNOWN`), or the job fixes the base | the job goes back to the builder, as always |
| `wait: main is broken (#n)` | the base fails the same checks | the job is **held**: it stays at `gate` with `base_wait` in `job.json` and the note `main is broken: waiting for #n`. No builder runs, no round is spent and no `concurrency` slot is used |

- **Only a real FAIL holds a job.** `UNKNOWN` (the install failed, git failed, exit 126 or 127, a signal, a busy lock) never does.
- **A failure is confirmed.** The first FAIL of a tip is run once more, fresh, before it holds a job or opens an issue: a flaky or one-off failure does neither. A FAIL that was confirmed is marked in the state and the next job that meets it does not run it again. A FAIL is also good for an hour at most (in the cache and for a held job, which is then checked again even if the tip did not move).
- **One fix issue per breakage.** The first hold finds the one open `factory:base-fix` issue or creates it (`eminzo base fix-issue` does the same by hand). If `gh` fails, the job still waits and the note says how to create the issue.
- **The fix job is exempt.** A job whose issue carries `factory:base-fix` (`job.json` `base_fix`) is checked on everything, never narrowed to its files, and never held.
- **No shortcut.** `job <id> to build` and `job <id> promote` refuse a real gate failure that `job <id> base` has not answered, and refuse a held job.
- **A held job in its last round waits** instead of escalating; when its PR is merged by hand, `to merged` ends the wait. Every wait is kept in `base_waits`.
- **Never a deadlock.** A job held at the gate is not "ahead" for `job <id> overlap`, so the job that fixes the base never waits for the job that waits for it.
- **Resume.** On every `run`, `job <id> base` is called again for each held job. A tip it already checked prints `wait:` at once; a new commit on the base is checked again (`--fresh` forces it).
  - Still red: the job keeps waiting (`wait: main is broken (#n)`), and its recorded commit moves to the new tip; no second issue is created. A check that could not run (`UNKNOWN`, or the tip cannot be read) does not release the job either: it stays held and is tried again on the next run.
  - Green, for a job that was held: the engine merges the base into the job's branch **in the job's own worktree** (the one `job.json` names, which must be `.worktrees/<id>` on `factory/<id>`), pushes the branch (never a force push, and never the base branch) and runs the gate again. `resumed: GATE: PASS` goes on to review. `resumed: GATE: FAIL` is the job's own failure now: it goes back to the builder through the normal path. A job that was never held is never merged or pushed by `base`: a green base only means the failure is its own (`own:`), and it goes back to the builder as before.
  - A merge that conflicts is not resolved by itself: the job goes to `needs-human` with the note `merge stopped at sync with <base>`, as the merge stage does. A failed push does the same.
  - The merge stage looks at it too: when its post-sync checks fail and the base fails them as well, the job still ends in `needs-human` (nothing waits during a merge), but the note says `main is broken (#n)` and a fix issue exists.
- **Where to look.** `job summary` shows `gate (waits for main, #n)`; Ask Eminzo lists the job as waiting with kind `fix-base`; the dashboard shows the note.

### How each criterion is verified

Each acceptance criterion says HOW it is verified, so tests are written where they protect behavior and not for docs, copy or styling: `- AC-1 [test]: Given ..., when ..., then ...` in `spec.md` (for an `xs` job, in `intake.md` `## Scope`). A criterion with no tag is `[test]`, so old specs, xs scopes and existing jobs keep working.

| Method | What it is | Proof |
|---|---|---|
| `[test]` | behavior in code: logic, data, an API, permissions or auth, state, calculations, errors, CLI output, and UI behavior (clicking X does Y) | one automated test, written first, with the AC id in its name |
| `[demo]` | a purely visual result: layout, spacing, colour, visual hierarchy | the UI or UX review lens says it checked it (`## Criteria` of `review-ui.md` / `review-ux.md`); when no such lens is routed, `review-code.md` does |
| `[inspect]` | documentation, copy or text, comments, style-only changes, renames, config values | `review-code.md` has a bullet `- AC-n ...` under `## Criteria` saying it checked the criterion in the diff |

A criterion that changes how code behaves is never `[demo]` or `[inspect]`, and nobody writes a change-detector test (a test that only asserts the text of a doc or a label). `selfcheck` checks three rules in code and WARNS about each break, naming the AC and the rule (a warning never fails it; the builder fixes what it can and lists the rest in `## Notes for the next round`, the gate shows them to the reviewers in `context.md` and on the PR, and the reviewer's judgment is the safety net): a. every `[test]` criterion is named in a test the branch added or changed; b. when intake's risk is `high`, every criterion is `[test]`; c. when the branch changes a behavior file (not a test, not documentation, not a style file `.css .scss .sass .less`, not a tooling, manifest or lock file: `package.json`, `go.mod`, `pyproject.toml`, `requirements*.txt`, `tsconfig*.json`, `.eslintrc*`, `.prettierrc*`, `.editorconfig`, `.npmrc`, `.gitignore`, `.github/**`, `.circleci/**`, `yarn.lock`, `go.sum` and the other lock files) at least one criterion is `[test]`. A tooling, manifest or lock-file change may be all `[inspect]`: the gate still runs the whole suite for it, so existing tests catch a break; app config and data (`data/*.json`, i18n files, `config/app.yaml`, an OpenAPI spec, Helm values, `.env`) are behavior and need a `[test]` criterion; risk `high` still forces `[test]`. Documentation for rule c is the same list as the gate's skip: `checks.docs_paths` when set, else the default, so a team that sets `[]` (its markdown is a runtime input) gets no exemption for it. An unknown tag (`[x]`, `[WIP]`) is ignored and counts as `[test]`, the strictest method, so an old spec keeps working.

The engine reads the criteria only under `## Acceptance criteria` (with its `### <repo>` sub-headings in a multi-repo spec), for `selfcheck` and for the approver alike. An `AC-n` mentioned in another section, such as an Assumptions bullet, defines nothing (selfcheck warns about it). `job <id> to build` and `to spec-review` refuse a spec only when the engine cannot read any criterion; every other criteria rule prints a warning on stderr. Only a legacy spec with no such section is read whole.

Whenever the spec leaves the spec stage (`to spec-review` or `to build`), the engine checks the criteria and refuses with every problem, each naming the AC and the rule, so the spec writer fixes them before any build: a. the spec has no `## Acceptance criteria` section, or the section defines no AC; b. an AC is defined twice with different methods (an untagged or unknown-tag definition counts as `[test]`; the same method twice is fine); c. a line outside the section reads as a definition of an AC the section does not define (a criterion under the wrong heading). A mention outside the section of an AC the section defines is fine.

The comment `to spec-review` posts on the issue also lists the criteria as the engine parsed them (`AC-1 [demo], AC-2 [test]`, one line per repository in a multi-repo spec), so the person approves what the factory will enforce, not only what the spec says.

Review and approval follow the method: `review-code` asks `CHANGES` for a `[test]` criterion without a real test and for a behavior criterion tagged `[demo]` or `[inspect]`; a change-detector test is only a `[minor]`, because another round costs another gate. The script approver (`approve`) checks that every `[demo]` and `[inspect]` criterion has a bullet `- AC-n ...` under `## Criteria` in the review of the CURRENT round that should confirm it (a quote of the spec, a finding or an older round does not count; a lens that passed earlier and does not rerun leaves it unconfirmed) and is inconclusive otherwise, so the LLM approver decides; every `[test]` criterion rides on the gate and on the code reviewer: `selfcheck` only warns about an untested one, so the reviewer's `[blocker]` is the guard. The code reviewer opens each criterion's test, not just its name, and writes `- AC-n [test]: ...` under `## Criteria` with the code change that would make it fail (in a repeat review, only for the criteria whose code or test the round changed); `approve` does not read these lines.

### Budget, task list and problems

- **Budget.** In the build stage, `job <id> prompt` adds `Budget: round <n> of <max_rounds>; <k> gate retries left` once the job knows its `max_rounds`. The builder paces the round with it: in the last round, or with no gate retry left, it fixes what the findings and the gate ask first and writes down what it could not finish.
- **Task list.** The Claude builder has `TodoWrite`, one item per acceptance criterion. Codex keeps its own plan.
- **Problems.** `build.md` has a `## Problems` section (or `None`) for what got in the way outside the code: a missing file, a credential that fails, a command that fails with no useful error. The approver lists those lines under `## For the human` when it escalates, and the dashboard shows them with the rest of `build.md`.
- **Before you finish.** The Claude wrappers no longer ask the agent to run `head -1` on its file: the `Stop` hook (`ensure-output`) already refuses to let it finish without the right first line. Codex has no hooks, so its profiles keep the `head -1` step.

### The spec writer reads the code with a read-only shell

- **Files seen.** Intake may end its `intake.md` with `## Files seen`, the files its searches confirmed, one line each. The spec writer starts there instead of searching again.
- **Read-only Bash.** The spec writer has `Bash` to explore fast (`git grep`, `git log`, `git show`, `ls`, `rg`, `find`, `cat`, `head`, `sed -n`). On Claude a `PreToolUse` hook (`read-only-bash`) allows a command only when every part of it is on that read-only list and refuses the rest: other programs, git subcommands that are not reads, `git -c`, environment assignments in front of a command, `find -exec` or `-delete`, `sed -i` or a `sed` script that writes, output redirections to a file, `tee`, and command or process substitution. Unlike `guard-tests` it fails closed: input it cannot read is refused. Codex has no hooks, so the role text is its only guard.

### The builder's plan and self-check

- **Plan.** Before its first code edit, the builder writes `factory/jobs/<id>/plan.md` (at most 30 lines) with four sections:
  - `## Files that change`
  - `## Order of work`
  - `## Risks`
  - `## Proof`: the test for each `[test]` AC, and what will be shown for a `[demo]` or `[inspect]` one
- **Self-check.** Before `STATUS: READY` it runs `selfcheck` (see the command reference). Only a protected test changed or an uncommitted change fails it; process rules are warnings that the gate then lists in the round's `context.md`.
- **build.md across rounds.** `build.md` lives in the job folder while its round runs. When the job goes back to build for a review with `CHANGES` or a rework, the engine moves it to `round-<n>/build.md`, so the next builder reads its handoff (`## Notes for the next round`) there and the job never loses it. The dashboard lists it as `round-<n>/build.md`. After a failed gate the round does not change (see below): the file moves to `round-<n>/build-gate-fail-<k>.md`.
- **What review-code checks.** That the diff matches the plan, or that `build.md` explains why it does not.
- **How much review-code reads.**
  - It reads every hunk of the diff it reviews; `context.md` is a map, not a substitute.
  - A passing gate is where it starts, not its evidence.
  - Edge cases include a failure halfway through, concurrent calls and volume.
  - `## Checks` ends with `Files not opened:`, naming each file of the reviewed diff (this round's in a repeat review) whose hunks it did not read and why, or `none`. The engine does not check that line: a person reads it.

### Guidance map

- **What it is.** When intake is accepted, the engine pins the repository's own guides at one commit of the base branch (`origin/main`, fetched first) and writes `factory/jobs/<id>/guidance.md`, a short map with one line per guide. Nothing is configured.
- **What it lists.** Root and folder `CLAUDE.md` / `AGENTS.md`, `.claude/rules/`, skills (`.claude/skills/` and `.agents/skills/`, except the factory's own `eminzo-*` and `atlas-*`), ADRs with their status (accepted, proposed, superseded, deprecated, rejected or unknown), `factory/product-map.md` with its review state, and `factory/review.md`. A skill name found in both `.claude/skills` and `.agents/skills` is listed and pinned once, from `.claude/skills`.
- **Copies, not live files.** The listed files are copied from that commit into `factory/jobs/<id>/guidance/<repo>/`. A guide edited on the job branch or in a working tree never changes what the job follows, and two machines at the same commit read the same map. Later rounds, `revise-spec` and `promote` keep the pin.
- **Folder instructions come from the map.** Claude Code and Codex agents read the same map. Codex never loads nested `AGENTS.md` files by itself, so the map lists every nested file and agents open the ones of the folders they work in.
- **Claude Code agents start without `CLAUDE.md` files.** The guided Claude agents (every role except intake) set `omitClaudeMd: true`, so they do not load the user's personal `CLAUDE.md` or the project's at startup (managed policy files still load); the map is their source. A nested `CLAUDE.md` is still loaded on demand by Claude Code when the agent works in that folder. The field needs Claude Code 2.1.271 or later. A job without a `Guidance:` line (an older job, or a pin that failed) has no map, so the agent reads the root `CLAUDE.md` and `AGENTS.md` of its repository and the folder instructions of the folders it works in. Intake runs before the pin and keeps loading them as before.
- **Codex agents keep loading `AGENTS.md`.** Codex has no switch for it: it loads the personal `AGENTS.md` and the files from the git root down to the working directory. That is why the "map wins" rule below exists.
- **Several repositories.** Each repository is pinned once, when the job first knows it: the main one and those intake's `## Repositories` names when intake is accepted, and any repository the plan adds when the job enters build. A repository already pinned keeps its commit and its copies; the map gets a section per repository, and one without a usable checkout on this machine is listed as not pinned.
- **Same commit, same map.** The map carries no time, so two machines at the same commit write the same text; the pin time is only in `job.json`.
- **The prompt.** `job <id> prompt` adds `Guidance: factory/jobs/<id>/guidance.md` and drops the `Review policy` line, because `review.md` is in the map. A job started on an older engine has no `guidance` and keeps today's lines.
- **The pin is a normal fetch.** Like `git fetch`, it updates `refs/remotes/<remote>/<branch>` in your checkout; it does not touch your branches or working tree.
- **Symlinks and limits.** A guide that is a symlink to a tracked file of the repository (for example `AGENTS.md` pointing to `CLAUDE.md`) is copied as that file. A guide that points outside the repository, is over 1 MB or has an unsafe path is skipped and listed on one `Skipped:` line of the map.
- **Decisions with a check.** An ADR can name the check that keeps it true with a line `Enforced by: <path or command>`. The map does not change; `eminzo init checks` and `eminzo doctor` list accepted ADRs that have none (see "Decisions with a check" in the guide).
- **Precedence.** Eminzo process (stages, files, verdicts, branch, commits, PR) > accepted ADRs > rules, skills, `CLAUDE.md`, `AGENTS.md`. The spec decides what is built; guidance decides how. A process instruction inside a guide is ignored and noted. Instructions already loaded into an agent (personal files, or a `CLAUDE.md` or `AGENTS.md` read from a working tree) never override the pinned map: where they differ, the map wins.
- **What each role does.** The spec writer always reads the root instructions and the product map, cites the accepted ADRs it applies in `## Design`, and lists in `## Guidance conflicts` (or writes `None`) whatever the request can only meet by breaking an accepted ADR. The builder follows the guides, lets an accepted ADR decide where the spec is silent, lists what it applied under `## Guidance used` in `build.md`, and records a departure from an accepted ADR under `## Spec deviations`. Reviewers judge against the same copies: breaking an accepted ADR or a MUST / NEVER / required rule that the diff introduces is a `[blocker]`; departing from a convention or a skill gets the lens's normal severity; a violation already on the base is not a blocker. The approver escalates a departure from an accepted ADR. Intake does not change. A job without a `Guidance:` line (started on an older engine, or whose pin failed) works as before, except that its agents read the root `CLAUDE.md` and `AGENTS.md`, and the folder instructions of the folders they work in, by themselves. The spec names the skills it applies on one line of `## Design`, `Skills: <name>, <name>` (or `Skills: none`); the builder reads them before its first edit. Each reviewer reads the ones that bear on its lens before judging and accounts for every skill on that line with two literal lines in its review, `Skills read: <names>` (or `Skills read: none`) and `Skills skipped: <name> (<why>)`, one entry per skipped skill (or `Skills skipped: none`). With pinned guidance, approve is inconclusive when a routed review of the round leaves out a skill on the spec's `Skills:` line, naming the review and the skill so the approver judges it; with `Skills: none`, no `Skills:` line, no `Guidance:` line or in the xs lane it checks nothing.
- **Conflicts need a person.** A spec whose `## Guidance conflicts` lists anything (not `None`, not empty) cannot go straight to build, whatever `spec_review` says: `to build` is refused, `to spec-review` is allowed, and the developer runs `approve-spec` or `revise-spec`, as for a plan that asks work from another repository.
- **Long root files.** `eminzo doctor` warns when the root `CLAUDE.md` or `AGENTS.md` has more than 100 lines: every agent of every job reads it, so folder-specific parts belong in folder instructions, `.claude/rules` or skills.
- **Failures.** If the fetch fails, the last known `origin/main` is used and the map says "not fetched"; the working tree is never used. If the pin fails altogether, the engine warns and the job goes on without guidance.

### Review policy (optional)

- **The template.** `factory/bin/init review` (run by setup) writes a fully commented `factory/review.md`; it has no effect until a team edits it.
- **What it can set.** A cap on `[minor]` findings per lens, paths and kinds of findings not to report, and the repository's own checks. The four review lenses read the main checkout's copy.
- **What it can never hide.** A `[blocker]`, a security finding or a failed acceptance criterion.
- **Branch edits.** A branch that changes `factory/review.md` makes the script approver inconclusive, as a change to `checks.sh` or `config.json` does.
- **Proof for blockers.** Every `[blocker]` carries an indented `Proof:` line: the `path:line`, why it is wrong and how to reproduce it.
  - The approver lists each open blocker as proven or not proven for the human.
  - A lens with `CHANGES` is always an escalation.

### Who merges an approved job

- **The factory**, with `auto_merge` on, after syncing the base and running the gate again.
- **A person**, when the approver wrote `## For the human` in `decision.md`, the job is high risk or it touches the security surface (the job's or its main repository's; a person merges the other repositories anyway). The approver uses that section when the work is finished but needs a person's eye (auth, payments, data, secrets, a new runtime dependency, a public interface, licensing). The engine still syncs, gates and readies the pull request, posts the section on it, records the reasons in `job.json` `person_merge`, and the job waits at `awaiting-merge` with the note `person merge: <reasons>`.
- **The builder again**, when the only file that conflicts with the base is `factory/project.md` (every job appends to it, so two jobs often collide there), a round is left and the lane is not xs. The approve script prints `rework: <reason>` and writes no `decision.md`; `job <id> to build` (`approve>build`) starts a new round with the reason as a `Rework:` line in the builder's prompt, and the builder merges the base into the branch, keeps both sides' entries in `factory/project.md`, commits and pushes. Any other conflict, or `factory/project.md` together with another file, still escalates; so does the last round.
- **Nobody yet**, on `ESCALATE`: something is wrong (a failed check, a conflict, a deviation that changes the Goal) and the job goes to `needs-human`.

### Learning record

When a job ends (merged, or rejected because its pull request was closed, also when the pull request was merged or closed outside the factory), the engine writes `factory/jobs/<id>/learning.md`. No agent or model writes it: it is built from the files already in the job folder, so the same folder always gives the same record. It holds, at most 40 lines of one line each:

- the header: issue, outcome, rounds, finish date, engine version and the short commit of the guidance map the job was pinned to (`none` for a job that has no map);
- `## Gate`: each failed gate, with the steps that failed;
- `## Reviews`: each `CHANGES` review with its first `[blocker]`;
- `## Lessons`: the approver's lessons;
- `## Guidance used`, `## Guidance conflicts` and `## Spec deviations`: what the builder and the spec said about the guides;
- `## Product map impact`: the product map statements the spec says the change alters.

A section with nothing to say is left out, and an old job missing some of those files still gets a record. When a job is finished again the record is overwritten, never extended. If it cannot be written the engine only warns: the job's result does not change. The record is also shared with the team:

- **One branch, one pull request.** Right after writing the record, the engine puts it on the branch `factory/learnings` as `factory/learnings/<finish date>-<job id>.md` and opens one pull request, or updates the one that is already open. The branch is rebuilt each time from the latest base plus every record not yet merged, so two people finishing jobs at the same time end with one branch holding both records. Only this branch is ever force-pushed, with a lease; if someone else pushed in between, the engine rebuilds and tries again, up to 3 times.
- **Lessons.** The same pull request adds lessons to `## Things the builder gets wrong` in `factory/project.md`: a lesson enters when it appears in 2 or more jobs. It is appended as a plain `- ` line; what is already in the section is never rewritten or removed, and nothing is added once the section has 15 bullet lines. The pull request body lists the records added, the lessons that entered and a few suggestions with their evidence: a gate step that failed in several jobs, a decision named in several blockers (does it need a check?), a guide no recent job used and product map statements to update. A person merges it.
- **Best effort.** Sharing never changes a job's result. With no network, no permission or no `gh`, or when it takes longer than about 90 seconds, the engine only warns and the record goes out with the next job's share. The commit and push follow your git config (signing) and skip your git hooks, which cannot run in the temporary worktree. If someone closes the pull request without merging it, the next share opens a new one.
- **Turn it off.** Set `"learnings": { "share": false }` in `factory/config.json` and the records stay in the job folders.
- **By hand.** `eminzo job lessons` runs the same share again (`--dry-run` prints the plan and pushes nothing). It counts lessons over every record; `--last N` limits that to the last N. `eminzo job lessons --backfill` first writes records for finished jobs that have none, such as jobs from before this feature.
- **History.** `eminzo job lessons` and `eminzo job metrics` also read the records already merged into the base branch, so the numbers are the team's, not one laptop's. A job counts once, even when it is both local and in the repository. A record lists only what went wrong, so a merged record with no `round 1: FAIL` line counts as a round-1 gate pass, and per-lens rates and minutes stay local. The dashboard (`board.json`) shows local jobs only; `job metrics` shows the team's.

### What you can read afterwards

- **One summary sentence.** Every artifact starts with its machine line (`ACCEPT`, `STATUS: READY`, `GATE: PASS`, `VERDICT: PASS`, `APPROVE`…), then one plain sentence, then short sections and tables.
- **checks.md.** It also has an `ENGINE: x.y.z` line, a table of steps and the last 60 lines of the log. The full log is `checks.log`, capped, in the job folder: it is never served by the dashboard or attached to a PR.
- **The Factory record.** The pull request description carries a section between `factory:record` markers with:
  - intake decision and risk;
  - the number of ACs;
  - the plan;
  - the gate result;
  - each lens's verdict;
  - the decision;
  - the engine version.

  The section ends with one hidden line, `<!-- factory:facts {...} -->`, holding the job's facts as JSON:
  lane, size, risk, surfaces, round, start time, time it entered approve, known cost and the approval decision. It carries no
  free text. `factory/jobs` stays on the machine that ran the job; this line is how the rest of the team,
  and Ask Eminzo's estimates, can learn from finished jobs (`factory/lib/record-facts.js` parses it).

  The engine updates only that section, and only when the PR is open.
- **The engine version.** `job.json` records `engine_version` when the job starts, at every round and when a failed gate goes back to build.
- **Lessons.** `decision.md` ends with `## Lessons`; a lesson seen in 2 or more jobs reaches `factory/project.md` through the shared learning pull request (see "Learning record").
