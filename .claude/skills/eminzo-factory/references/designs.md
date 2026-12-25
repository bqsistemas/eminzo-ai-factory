# Designs

<!-- rule: designs -->
- **designs** (before intake): only a Claude Code session logged in to claude.ai downloads Claude artifacts.
  Before the worker's intake for a job, after `factory/bin/job new` and again when a job in `needs-info`
  comes back to `intake` (`job <id> to intake`), run `factory/bin/job <id> designs`. It prints `none`, or one
  `<url> <folder>` line per pending Claude artifact the issue links. For each line:
  - Without the Artifact tool, or without access to claude.ai: `factory/bin/job <id> design-failed '<url>' no-tool`.
  - Otherwise use the Artifact tool's read action on the artifact that link names, and only that one: list its
    files and save them under `factory/jobs/<id>/<folder>/` with their own names (`project/...`). A Design artifact:
    save `project/canvas.json`, run `factory/bin/job <id> design-artboards '<url>'`, then read and save only the
    files it prints. A plain HTML artifact: save its page as one `.html` file. An artifact you do not own (the read
    returns only a summary): save that summary as `summary.txt`.
  - Then run `factory/bin/job <id> design-images '<url>'` and download only the images it prints: read
    each by its id (`blob`) or relative path (`path`) and save it at the local path it prints. Download no other image, font, stylesheet or script. An unreadable image is skipped (the
    engine lists it as not downloaded).
  - Then run `factory/bin/job <id> design-done '<url>' <folder>`. When the artifact or one of its files cannot be
    read, run `factory/bin/job <id> design-failed '<url>' <code>` instead, with `no-permission`, `not-found`,
    `too-large`, `unsupported` or `error`.
