# Several repositories

<!-- rule: repo-plan -->
**Cross-repo plan.** When `intake.md` has a `## Repositories` section with a related repository marked `change`, the worker
adds the plan to `spec.md` (`## Repositories`, one line per repository, providers first, with an optional `; surfaces: <list|none>`; `## Contract`; and the `## Acceptance criteria` grouped under one `### <name>` sub-heading per repository; no `built by`, no `## Wait`; the grammar is in its role). `job <id> to build` and
`job <id> to spec-review` read it and refuse an invalid plan with every problem: start a fresh worker once with those problems. When
the plan names a repository other than this one, `to build` is refused even when `spec_review` is off, and `to spec-review` is
allowed: run it, and tell the person why the spec waits (the plan asks work from other repositories), then wait for their
`approve-spec <n>` or `revise-spec <n> <notes>`. `approve-spec` stays a person's command: never run it yourself. The same holds for a `spec.md` `## Guidance conflicts` section that lists anything other than `None`: `to build` is refused even when `spec_review` is off, `to spec-review` is allowed, and you tell the person which guides the request conflicts with. The plan is stored in
`job.json` (`plan`). At `to build` the engine makes one worktree per repository of the plan under
`.worktrees/repos/<name>/<job-id>` (branch `factory/<job-id>`, cut from that repository's own base) and writes them in `job.json` (`repos`, plan order, this repository
included); it refuses, naming the repository, a repository whose checkout is not `ok` on this machine (`related_checkouts` in `factory/config.local.json`) or whose
branch `factory/<job-id>` already exists on its remote: tell the person, and the next `run` tries `to build` again. A plan of one repository changes nothing: the job
builds only this repository, as before. With several repositories the worker builds them in plan order and says which one it is on with `job <id> building <name>`; its prompt
(`job <id> prompt`) carries the `Repositories`, `Repo`, `Pull requests` and `Review scope` lines: never write them by hand, pass the whole prompt.

**Several repositories.** When `job.json` has `repos`, the worker works repository by repository, in the order of the
   `Repo` lines of its prompt, and runs `factory/bin/job <id> building <name>` at each; it pushes every branch and never
   opens a pull request. Only those worktrees may be edited, never a related checkout (Codex has no hook: the role says so).

With several repositories the prompt's `Review scope:` line says which repositories each lens reviews; reviewers read one diff with a section per repository (`round-N/context.md`). A carried lens reruns when any repository in its scope changed since its previous head.

With several repositories (`repos` in
   `job.json`), `to merging` syncs and gates every repository, readies every pull request and parks the job at
   `awaiting-merge`: people merge the other pull requests in plan order and the factory merges the main one last (a person does with `person_merge`),
   then closes the issue. On every run, for an `awaiting-merge` job with `repos`, run `factory/bin/job <id> merges`
   first and act on its first word: `waiting:` (nothing to do), `ready:` (`to merging`), `merged` (`to merged`),
   `closed: <name> #<n>` (a related pull request: `to needs-human --note "<name> #<n> closed without merging"`; the main one:
   `to rejected`) or `unknown:` (try again next run). A merge out of order is reported, never blocked. The factory never
   closes another repository's pull request.
