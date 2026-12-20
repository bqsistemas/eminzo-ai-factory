# Rework

- `/eminzo-factory rework <n>`: the job for issue `<n>` is in `needs-human`. It may have been
  parked by a "Request changes" review (note `changes requested on PR #<n>`).
  - With a PR: run `factory/bin/job <id> to build`. It quotes the PR's review
    comments from the repo owner, members and collaborators into
    `round-N/review-human.md`. Then continue the job at **build**.
  - Without a PR (it stopped at intake, spec or build): once the human has fixed the
    cause, run `factory/bin/job <id> to <parked_from>` (`parked_from` is in `job.json`;
    a refusal names it), then continue the job at that stage.
  - With a provider (`/eminzo-factory rework <n> claude` or `codex`): first run
    `factory/bin/job <id> provider <provider>` (skip it when `job.json` already has that
    provider). It re-routes `agents` and `models` for the new provider and keeps the stage;
    no agent of that job may still be running. A refusal stops the command. Then continue
    as above (`job <id> worker` then plans a new session on the new provider).
