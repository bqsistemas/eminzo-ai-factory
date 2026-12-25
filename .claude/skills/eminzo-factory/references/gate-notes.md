# Gate notes

When `checks.md` carries a `Flaky:` line the checks failed once
    and passed on the engine's second run: go on to review all the same, tell the person ("job <id>: the gate
    passed only on a second run"), and leave the merge to them (the engine sets `person_merge` itself, you never
    merge it). A `GATE: FAIL` that carries a `Failure confirmed:` line was run twice: it is not one flaky test.
  - A gate whose `checks.md` has `Checks timed out: yes (<n> minutes)` (`checks.gate_timeout_minutes`) is a
    hung or too slow suite, not something the worker fixes: do not run `base`, do not `to build`; run
    `job <id> to needs-human --note "gate timed out after <n> minutes"` and tell the person.
  - A `Machine load:` line above 2 per core is informational: mention it to the person if a gate failed or was flaky.
