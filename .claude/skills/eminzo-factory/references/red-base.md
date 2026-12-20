# Red base

A job at `gate` whose
   `job.json` has `base_wait` is held by a broken `<base>` (**red-base**): it needs no PR check beyond
   `to merged`: on every `run`, after the PR checks, run `factory/bin/job <id> base` for each such job (it
   re-runs the checks only when `<base>` has a new commit; otherwise it prints `wait:` at once), act on its
   first word (`own:`, `wait:`, `resumed:` or `needs-human:`, as listed under **gate** in SKILL.md), and run it again after any job of this run merges.

`wait:` means `<base>` fails the same checks: the job is held at
    **gate** (`base_wait` in `job.json`, note `<base branch> is broken: waiting for #<n>`): spawn nothing, it
    uses no `concurrency` slot and spends no round, even in its last one. `to build` and `promote`
    refuse a real gate failure that `base` has not answered, and a held job. When `<base>` passes
    again `base` itself merges it into the job's branch, pushes it and
    runs the gate again: `resumed: GATE: PASS` means `job <id> to review`; `resumed: GATE: FAIL`
    means the failure is now the job's own (go back to build as for `own:`); `needs-human:` means
    the merge conflicted or the push failed: report it and spawn nothing. A held job is not gated
    again on a later `run`: only `factory/bin/job <id> base` runs for it.
