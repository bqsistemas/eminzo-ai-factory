# Files and labels

```
factory/
  config.json           concurrency, max_rounds, auto_merge, spec_review (false by default), language, routing table, models,
                        prices, protected tests, repo
  config.local.json     optional, gitignored, per developer: concurrency, default_provider, language, max_rounds (lower only),
                        auto_merge (false only), spec_review (false, true or a list of risks; it wins either way); anything
                        else is refused. `factory/bin/job config [<key>]` prints the effective
                        config with each key's origin (`team` or `local`)
  checks.sh             the repo's checks; the gate runs the main checkout's copy
  bin/job               the only writer of job.json and board.json; every transition
  bin/gate <id>         runs checks.sh in the worktree, guards protected tests → round-N/checks.md
  bin/route <id>        prints the agent set for intake.md (job does this at intake → spec)
  bin/approve <id>      the deterministic approver: approve | escalate: <reason> | rework: <reason> | inconclusive: <reasons>
  bin/nudge             a manual tool: runs checks.sh in a job's worktree (focused by default, `--full` forces all)
  bin/init [review|checks]  writes a first factory/project.md when missing; `init review` adds the commented review.md template; `init checks` writes a missing checks.sh (for an Nx or Turborepo repo that checks everything it only prints a suggestion)
  bin/base [fix-issue]  runs checks.sh on the tip of the base branch in `.worktrees/.base`: `base: PASS|FAIL|UNKNOWN` → factory/jobs/.base/; `fix-issue` finds or creates the one open issue (`factory` and `factory:base-fix`) that fixes a failing base
  bin/dashboard [port]  serves the dashboard (Node, no dependencies; default port 8000)
  bin/setup             creates or updates every GitHub label in lib/labels.js, the one list (`/eminzo-factory setup` runs it)
  roles/<role>.md       the role bodies, shared by Claude and Codex
  templates/project.md  the project.md template (required sections)
  board.json            all job.json files; the dashboard polls it
  jobs/<id>/            job.json issue.md intake.md spec.md spec-review-notes.md plan.md build.md decision.md merge-checks.md
                        design/ (index.json, and claude-<id>/ per Claude artifact the issue links; see **designs**)
                        (build.md is the current round's; a finished round's is round-N/build.md)
                        round-N/checks.md round-N/review-<lens>.md round-N/review-human.md
<repo>/.worktrees/<id>/ the job's worktree on branch factory/<id>
```

`board.json`, `jobs/` and `.worktrees/` are gitignored runtime state. GitHub labels:
`factory` (the queue; only people with triage or write access can add it),
`factory:needs-info`, `factory:needs-human`, `factory:xs` (asks for the XS lane; same
access rule, and never waives a criterion) and `factory:spec-review` (a job waits for the
developer's spec review).
