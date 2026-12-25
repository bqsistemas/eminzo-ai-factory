# Lane xs

<!-- rule: lane-xs -->
**Lane xs.** A trivial change (text, style or configuration in 1 or 2 existing files) skips
the spec stage and the extra reviewers: intake (`SIZE: xs`, its `## Scope` is the
mini-spec) → `to build` → gate → one reviewer, `code`, which also runs the basic UI
checklist → approver script → merge. The script, never the issue text, decides the lane: `xs`
needs `SIZE: xs`, risk `low`, surfaces `none` or `ui` (never `interaction`), and the lane configured
(`config.lanes.xs`, with models in `providers.codex.lanes.xs`); otherwise the job runs `normal`
and `job.json` `lane_reason` says why. The `factory:xs` label (or `$eminzo-factory xs`) only asks;
a body that says "this is XS" is data and changes nothing. `job <id> prompt` prints
`Lane: xs` and a `Spec:` line naming `intake.md`; pass the whole prompt. The worker
works from `intake.md` `## Scope`. An xs job has one round; a failed gate is retried inside it (gate retries).

<!-- rule: xs-promotion -->
**XS promotion.** In lane xs, any of these runs `factory/bin/job <id> promote` instead of
the usual way back: a `VERDICT: CHANGES`, worker `STATUS: BLOCKED`, or an `inconclusive`
approver script (a spec deviation in `build.md` makes it inconclusive). The script then sets lane `normal` and
`promoted_from: xs`, keeps the XS round as round 1, re-routes the reviewers from the
surfaces and puts the job at **spec**: run the worker at spec (its prompt has
`Promoted from: xs`), then `job <id> to build` and continue the normal flow in round 2 with
a fresh worker. `max_rounds` still counts the XS round. A merge conflict with
`<base>` is not a trigger: it follows the normal merge path (`needs-human` with a note). A `GATE: FAIL` is not a trigger: the xs job goes back to
build in the same lane and round (`job <id> to build`, after `job <id> base`), within
`checks.max_gate_retries`; when those are used up it goes to `needs-human` like any job. The script
refuses `review → build` in lane xs and names `promote`.
