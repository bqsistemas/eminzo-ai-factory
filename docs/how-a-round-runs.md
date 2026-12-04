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

Review and approval follow the method: `review-code` asks `CHANGES` for a `[test]` criterion without a real test and for a behavior criterion tagged `[demo]` or `[inspect]`; a change-detector test is only a `[minor]`, because another round costs another gate. The script approver (`approve`) checks that every `[demo]` and `[inspect]` criterion has a bullet `- AC-n ...` under `## Criteria` in the review of the CURRENT round that should confirm it (a quote of the spec, a finding or an older round does not count; a lens that passed earlier and does not rerun leaves it unconfirmed) and is inconclusive otherwise, so the LLM approver decides; every `[test]` criterion rides on the gate and on the code reviewer: `selfcheck` only warns about an untested one, so the reviewer's `[blocker]` is the guard.

### The builder's plan and self-check

- **Plan.** Before its first code edit, the builder writes `factory/jobs/<id>/plan.md` (at most 30 lines) with four sections:
  - `## Files that change`
  - `## Order of work`
  - `## Risks`
  - `## Proof`: the test for each `[test]` AC, and what will be shown for a `[demo]` or `[inspect]` one
- **Self-check.** Before `STATUS: READY` it runs `selfcheck` (see the command reference). Only a protected test changed or an uncommitted change fails it; process rules are warnings that the gate then lists in the round's `context.md`.
- **build.md across rounds.** `build.md` lives in the job folder while its round runs. When the job goes back to build for a review with `CHANGES` or a rework, the engine moves it to `round-<n>/build.md`, so the next builder reads its handoff (`## Notes for the next round`) there and the job never loses it. The dashboard lists it as `round-<n>/build.md`. After a failed gate the round does not change (see below): the file moves to `round-<n>/build-gate-fail-<k>.md`.
- **What review-code checks.** That the diff matches the plan, or that `build.md` explains why it does not.

### Review policy (optional)

- **The template.** `factory/bin/init review` (run by setup) writes a fully commented `factory/review.md`; it has no effect until a team edits it.
- **What it can set.** A cap on `[minor]` findings per lens, paths and kinds of findings not to report, and the repository's own checks. The four review lenses read the main checkout's copy.
- **What it can never hide.** A `[blocker]`, a security finding or a failed acceptance criterion.
- **Branch edits.** A branch that changes `factory/review.md` makes the script approver inconclusive, as a change to `checks.sh` or `config.json` does.
- **Proof for blockers.** Every `[blocker]` carries an indented `Proof:` line: the `path:line`, why it is wrong and how to reproduce it.
  - The approver lists each open blocker as proven or not proven for the human.
  - A lens with `CHANGES` is always an escalation.

### Project skills (optional)

A repository can have skills of its own (for example `checkout-ux` in `tienda-web`: "the checkout has at most three steps"). `skills` in `factory/config.json` makes the factory follow them.

| Question | Answer |
|---|---|
| How do I turn it on? | `"skills": ["checkout-ux", "api-errors"]`: names only. Unset or `[]` changes nothing. |
| Where is a name found? | The main checkout: `.claude/skills/<name>/SKILL.md`, else `.agents/skills/<name>/SKILL.md`. Then your home folder: `~/.claude/skills`, else `~/.agents/skills`. The first match wins, so the repository's copy beats a personal one. |
| Why never the job's branch? | Same rule as `factory/review.md`: a branch must not add or edit the guidance its own reviewers read. |
| What does the engine write? | `<job folder>/skills.md` when the job is created and every time it enters the spec, build or review stage (intake, revise-spec, resume, a failed gate going back to build, a next round and a promotion all count): each skill's name, the absolute path of its `SKILL.md` and its source (`repo` or `home`). Without declared skills there is no file, and one left by an earlier config is removed. |
| What if a name is not found? | It is listed as missing, with a warning. The job never stops for it. |
| What if the value is wrong? | A value that is not a list of plain names is ignored with a warning. A name with `/`, `\`, `..` or a leading dot is ignored, so nothing outside the skills folders is read. A symlinked skill folder is followed. |
| Who reads them? | The spec writer, the builder and the code, UI and UX reviewers. Intake, the approver and the security reviewer do not: they decide scope, risk and process. In a job that changes several repositories only the main repository's `skills` are used; related repositories' skills are not read. |

Skills shape the content of the work, never the process: **role rules (process) > spec (scope) > skills (how)**. A skill's instructions about the target branch, commit style, pull requests, other agents or flows, asking the user or writing other files are ignored, and the builder lists each one under `## Skill instructions not followed` in `build.md`. Reviewers judge the diff against the same skills: a departure is a finding of the severity the lens gives it, and a blocker only when it also breaks an acceptance criterion. No role gets a new tool.

### Who merges an approved job

- **The factory**, with `auto_merge` on, after syncing the base and running the gate again.
- **A person**, when the approver wrote `## For the human` in `decision.md`, the job is high risk or it touches the security surface (the job's or its main repository's; a person merges the other repositories anyway). The approver uses that section when the work is finished but needs a person's eye (auth, payments, data, secrets, a new runtime dependency, a public interface, licensing). The engine still syncs, gates and readies the pull request, posts the section on it, records the reasons in `job.json` `person_merge`, and the job waits at `awaiting-merge` with the note `person merge: <reasons>`.
- **Nobody yet**, on `ESCALATE`: something is wrong (a failed check, a conflict, a deviation that changes the Goal) and the job goes to `needs-human`.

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
- **Lessons.** `decision.md` ends with `## Lessons`; `eminzo job lessons` turns repeated ones into a pull request for `factory/project.md`.
