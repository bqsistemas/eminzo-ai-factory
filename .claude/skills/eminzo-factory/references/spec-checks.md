# Spec checks

<!-- rule: spec-reclassify -->
- **Reclassify.** Intake classifies from a quick look. The spec stage may add surfaces in
  `spec.md` `## Reclassify`; `job <id> to build` adds them (never removes one), routes their
  reviewers and records `reclassified` in `job.json`. An unknown surface is refused: send the worker back once.
- **Criteria check.** `job <id> to build` and `job <id> to spec-review` refuse a spec only when the engine cannot read any acceptance criterion
  (`the acceptance criteria in spec.md are not valid: ...`): send the worker back once. Every other criteria rule (a method
  defined twice, an AC outside `## Acceptance criteria`) is a `warning:` on stderr and the transition goes ahead; `selfcheck` also only
  warns about them, and the gate lists the warnings in `context.md` and on the PR.
