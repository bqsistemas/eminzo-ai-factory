# Rework

8. **rework**: for a needs-human job, use `factory/bin/job <id> to build` when
   a PR exists (the script quotes trusted review comments), otherwise resume
   from the recorded parked stage. With a provider (`$eminzo-factory rework <n> codex` or
   `claude`), first run `factory/bin/job <id> provider <provider>` (skip it when `job.json`
   already has it; no agent of the job may still be running; a refusal stops the command).
