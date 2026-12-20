# Checks slot

<!-- rule: checks-slot -->
- **Checks slot.** The full checks run one at a time on the whole machine, across every repository: the gate
  first waits (a few minutes, `checks.slot_wait_minutes`) for the slot. If it stays busy the gate runs nothing,
  does not touch the job and prints `<id> GATE: WAITING for the checks slot held by <repository> <job> since <time>`
  with exit status 4. That is not a failure: the job stays at **gate**, spawn nothing, never count it as a gate retry
  and never run `job <id> base` for it; run the gate again on the next pass. The same holds
  for `job <id> to merging` refused with `waiting for the checks slot` (the job stays at **approve**), and for `job <id> base`
  printing `slot: waiting for the checks slot ...` (neither `own:` nor `wait:`).
  `factory/bin/job checks-lock` says who has the slot.
