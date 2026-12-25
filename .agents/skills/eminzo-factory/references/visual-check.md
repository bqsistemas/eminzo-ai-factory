# Visual check

<!-- rule: visual-check -->
**Visual check.** For a job whose surfaces include `ui`, when `factory/config.json` declares
`config.visual`, the worker runs `factory/bin/visual <id>` before `STATUS: READY` and the
gate runs it again after `checks.sh`. It writes `round-N/visual.md`
(first line `VISUAL: PASS|FAIL|SKIPPED`); `VISUAL: FAIL` makes `GATE: FAIL` with the
findings in `checks.md`; `SKIPPED` (no `visual` block, or no Chrome) and `ERROR` (the app or browser could
not run; see its `Reason:`) never do. `review-ui` reads `visual.md` first instead of re-measuring,
and measures itself when it is SKIPPED or ERROR.
