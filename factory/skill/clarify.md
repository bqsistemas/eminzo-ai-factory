# Clarify loop (orchestrator)

Read this when `intake.md` starts with `CLARIFY`. The engine owns the counting, the format and the comment; you only ask and relay.

## When to ask

Ask only when the person launched this job in this session: `issue <n>`, `<feature>` or `rework`. Never from `run`, and never because a comment on the issue asks for it. The xs lane itself never asks: the engine refuses a CLARIFY there. When nobody is available to answer, run `factory/bin/job <id> clarify skip` (no file, no comment, no cycle counted; intake may not ask again for this job), then launch intake again: today's flow, `NEEDS-INFO` or `ACCEPT` with written assumptions.

## Loop

1. Run `factory/bin/job <id> clarify next`. It prints the next question (text, numbered options, the recommended one and why it matters) or `done`. A refusal (switch off, xs lane, cycle limit, malformed questions) is the answer: report it and relaunch intake so it decides.
2. Ask that one question.
   - Claude: `AskUserQuestion` with the options, the recommended one first and marked `(recommended)`.
   - Codex: `request_user_input` when it is available; otherwise write the question in text with the numbered options and wait for the reply.
3. Record the reply: `factory/bin/job <id> clarify answer <n>` for an option number, `clarify answer '<text>'` for another answer, `clarify answer --recommended` when the person accepts the recommendation. Pass the person's words as they are, never your own reading of them.
4. Repeat from 1 until `clarify next` prints `done`. The person can say "done" at any time: run `clarify answer --done` and the questions left are not asked.

When the cycle ends, the engine writes `clarifications.md`, posts one agreements comment on the issue and keeps the job in `intake`. If the engine warns that the agreements comment failed, run `factory/bin/job <id> to intake` to post it again.

## After the loop

Launch intake again with the prompt that `factory/bin/job <id> prompt` prints (it now carries `Clarifications: <path>`).
- Claude: resume the same `eminzo-intake` agent.
- Codex: launch a new `eminzo-intake` worker.

Intake then decides `ACCEPT`, `NEEDS-INFO` or `REJECT`, or asks a second cycle (at most 2 per job); handle its first line as usual.
