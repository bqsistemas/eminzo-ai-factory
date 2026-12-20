# Several repositories

<!-- rule: repo-plan -->
**Cross-repo plan.** When `intake.md` has a `## Repositories` section with a related repository marked `change`, the worker
adds the plan to `spec.md` (`## Repositories`, one line per repository, providers first, with an optional `; surfaces: <list|none>`; `## Contract`; and the `## Acceptance criteria` grouped under one `### <name>` sub-heading per repository; no `built by`, no `## Wait`; the grammar is in its role). `job <id> to build` and
`job <id> to spec-review` read it and refuse an invalid plan with every problem: send the worker back once with those problems. When
the plan names a repository other than this one, `to build` is refused even when `spec_review` is off, and `to spec-review` is
allowed: run it, and tell the person why the spec waits (the plan asks work from other repositories), then wait for their
`approve-spec <n>` or `revise-spec <n> <notes>`. `approve-spec` stays a person's command: never run it yourself. The same holds for a `spec.md` `## Guidance conflicts` section that lists anything other than `None`: `to build` is refused even when `spec_review` is off, `to spec-review` is allowed, and you tell the person which guides conflict. The plan is stored in
`job.json` (`plan`). At `to build` the engine makes one worktree per repository of the plan under
`.worktrees/repos/<name>/<job-id>` (branch `factory/<job-id>`, cut from that repository's own base) and writes them in `job.json` (`repos`, plan order, this repository
included); it refuses, naming the repository, a repository whose checkout is not `ok` on this machine (`related_checkouts` in `factory/config.local.json`) or whose
branch `factory/<job-id>` already exists on its remote: tell the person, and the next `run` tries `to build` again. A plan of one repository changes nothing. With several repositories the worker builds them in plan order and says which one it is on with `job <id> building <name>`; its prompt
(`job <id> prompt`) carries the `Repositories`, `Repo`, `Pull requests` and `Review scope` lines: never write them by hand, pass the whole prompt.

- **Several repositories.** When `job.json` has `repos`, the worker works repository by repository, in the order of the
  `Repo` lines of its prompt, and runs `factory/bin/job <id> building <name>` at each; it pushes every branch and never
  opens a pull request. Only those worktrees may be edited, never a related checkout.

- Several repositories: the prompt's `Review scope:` line says which repositories each lens reviews; give reviewers and the approver the whole prompt. A carried lens reruns when any repository in its scope changed since its previous head.

Several repositories: `to merging` syncs every repository with its base, reuses each gate that still holds (else runs it,
through the machine slot), readies every pull request, tells the related ones the order and binds the merged heads (`merge_heads`). People merge the pull requests in plan order; the factory merges the main one (`auto_merge` on, no `person_merge`) when every
repository listed before it is merged, and closes the issue when the last one is merged. Run `job <id> merges` each
pass and act on its first word as in the run steps. A merge out of order is reported, never blocked; a related pull request
merged before the approval, or closed without merging, goes to `needs-human`; a plan cannot change once pull requests
exist (reject the job and open a new issue). The factory never closes another repository's pull request.

A job whose `job.json`
   has `repos` (several repositories) and is at `awaiting-merge` runs `job <id> merges` first and acts on its
   first word: `waiting:` (people still merge the listed pull requests, in that order: nothing to do), `ready:`
   (every repository before the main one is merged and `auto_merge` is on: `job <id> to merging`, the factory merges the
   main pull request), `merged` (`job <id> to merged`), `closed: <name> #<n>` (a related pull request was closed without
   merging: `job <id> to needs-human --note "<name> #<n> closed without merging"`; the main one: `job <id> to rejected`) and
   `unknown:` (GitHub could not be read, nothing was recorded: try again on the next run); a second line
   `merged out of order: ...` is reported to the person, never acted on. Its other stages keep the rules above. Skip a
   job refused as an older cross-repository job.
