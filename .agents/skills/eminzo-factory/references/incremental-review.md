# Incremental re-review

<!-- rule: incremental-review -->
   **Incremental re-review.** Round 1 runs every routed lens. From round 2, only the lenses
   whose latest verdict was `CHANGES` rerun, plus `code` (it always reruns and focuses on the
   round's diff, `git diff <previous round head>..HEAD`), plus `security` when routed (it
   always reruns; never relax it). A lens that passed earlier is carried, unless the round's
   diff touches a file its latest review cites as `path:line`, or, with
   `config.review_paths[<lens>]` set, matches those globs, or, without it, touches any file
   outside docs and tests (the conservative default), or the head is unknown; then it reruns. A human rework
   reruns every lens. `job <id> prompt` is the authority: its `Review lenses:` line, its
   per-lens `Your previous review: ...` or `First review for this lens` line, its
   `Carried: <lens> from R<n>` lines and `Previous round head: <sha>` come from `job.json`
   (`round_heads`, set by `to review`); never work out any of them yourself, and give
   reviewers and the approver that whole prompt. Any lens with `VERDICT: CHANGES` returns to
   build (in lane xs: `job <id> promote`); every lens's latest verdict `PASS` moves to approve.
