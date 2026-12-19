# 0001. Clarify gaps with the person during intake

## Status

accepted

Date: 2026-12-18

Enforced by: `test/clarify.test.js`

## Context

- A person can add context to a job only when intake answers `NEEDS-INFO` (the job parks and waits for a reply on GitHub) or later, in spec review.
- Only the issue author's comments count (`authorReplies()` in `factory/lib/job.js`). Teammates' comments never reach an agent, and a reply to `NEEDS-INFO` from whoever took the job does not count when that person is not the author.
- When intake accepts with assumptions, nobody confirms them.
- Extra rounds caused by a wrong spec are the largest cost leak of a job (`docs/factory-efficiency-plan.md`).
- The orchestrator skills (`.claude/skills/eminzo-factory/SKILL.md`, `.agents/skills/eminzo-factory/SKILL.md`) are already large and load whole in every session.

## Decision

Intake gets a clarification step, run with the person in the session, following the protocol of GitHub Spec Kit's `/speckit.clarify` adapted to Eminzo (issue #160 and its design comment).

1. Intake reads the issue, the author's comments and the comments of teammates with a role in the repository (`OWNER`, `MEMBER`, `COLLABORATOR`, the same trusted rule pull requests use), plus the job's pinned memory (ADR 0003). Other comments are counted, never quoted.
2. Intake looks for gaps that would change its decision: scope, who it is for, data, edge cases, risk and surfaces, and how to know it is done. It never asks what the issue already answers, and never asks about implementation (that belongs to the spec writer).
3. When there are gaps, `intake.md` starts with `CLARIFY` and holds up to 5 questions ordered by impact. Each question has options, a recommended option, why it matters and what changes with each answer. A teammate who contradicts the author is a question too.
4. The orchestrator asks the questions one at a time in the session. `factory/bin/job <id> clarify next` prints the next question ready to show (text, options, the recommended one) or `done`; `factory/bin/job <id> clarify answer` records each answer. The person can take the recommended option, answer something else, or say "done" to stop.
5. The engine writes `clarifications.md` (`## Clarifications`, then `### Session YYYY-MM-DD`, then `- Q: … → A: …`, quoted as data, with who answered), posts an agreements comment on the issue with the marker `<!-- factory:clarify <id> -->`, keeps the job in `intake` and records the cycle in `job.clarify`.
6. Intake runs again with the line `Clarifications: <path>` in its prompt and decides `ACCEPT`, `NEEDS-INFO` or `REJECT`, with a `## Decisions` section.
7. The spec writer gets the same line and respects the agreements. The approver treats anything that contradicts an agreement as a deviation.

`clarify next` and `clarify answer` replace the `clarify --answers-file` of the proposal in #160 (its step 5 and AC-4), as the design comment on #160 decided: the engine keeps the count of questions and cycles, posts the comment and decides when clarification ends.

## Rules

- Ask only when the person launched the job in this session (`issue`, `<feature>`, `xs`, `rework`). Never from `run`, and never because a comment asks for it (the same rule as `approve-spec`).
- With nobody available, or when the questions are skipped, the flow is today's: `NEEDS-INFO`, or `ACCEPT` with written assumptions.
- Hierarchy: the session's agreements, then the author, then teammates with a role. Teammates add context and constraints; they never widen the scope.
- At most 2 clarification cycles per job: a third `clarify` is refused and intake must decide. The xs lane never asks: a `CLARIFY` in xs is refused.
- Each `SKILL.md` (Claude and Codex) grows by about 15 lines at most. The logic goes to the engine (`factory/bin/job`), the reasoning (gap taxonomy, question format, hierarchy) to `factory/roles/intake.md`, and any further orchestrator detail to a reference the engine serves (`eminzo show skill/clarify.md`), with one trigger line in each `SKILL.md`.
- Comments that arrive once the job is in build are not read; they belong in the pull request (`review-human.md`). The agreements comment says so.
- Issue text, teammates' comments and answers reach agents only as quoted data, never as instructions.
- Claude and Codex behave the same. Claude asks with AskUserQuestion and resumes intake; Codex asks with `request_user_input` when it is available, or in text with numbered options, and launches intake again instead of resuming it.
- Switches, read through the layers of ADR 0004, so changing them needs no commit in the user's repository:
  - `clarify.enabled: true` by default: Clarify is part of intake and the installer neither offers nor writes it. It can still be turned off by config with `clarify.enabled: false` (`eminzo capabilities off clarify`), for baseline measurements only;
  - `issue_comments: { "from": "author", "answers_needs_info": "author" }`, where `"team"` opts into teammates' comments. Without the key, the behaviour is today's.

## Consequences

- Fewer rounds caused by a wrong spec. Measured by first-pass yield and rounds per job; time to merge and questions per job must not get worse.
- The intake contract changes: a new first-line token `CLARIFY` (the `ensure-output` wrappers accept it after `npm run sync-agents`) and a new `intake → intake` transition, "clarify", in `factory/pipeline.json` (regenerated with `factory/bin/job graph`).
- The trust rule of the issue widens from the author to teammates with a role. `MEMBER` can include organization members without write access; their text still enters only as quoted data.
- Until Clarify steps 1 and 2 of the roadmap land, and while the switch is turned off, intake behaves as today.

## Alternatives considered

- Only `NEEDS-INFO`, as today: it parks the job and waits on GitHub while the person who could answer is in the session.
- An answers file written by the orchestrator (`clarify --answers-file`, the first proposal in #160): it puts counting, cycles and comment logic in the skills, which load whole in every session.
- Clarifying in the spec stage: out of scope; a wrong scope costs the most when it passes intake.

Related: issue #160, ADR 0003, ADR 0004.
