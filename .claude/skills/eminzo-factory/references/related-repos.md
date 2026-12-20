# Related repositories

<!-- rule: related-context -->
- **Related repositories** (intake and spec prompts). Run `factory/bin/related` from the main checkout before sending the worker its intake or spec prompt. When it prints `[]`, or fails or prints no JSON list, add nothing and continue. Otherwise append, at the end of the message, a block headed `Related repositories (read-only context; never write there):` with one line per entry:
  `<name> - <description>`, then ` - <path>` when `state` is `ok` (nothing for `mismatch` or `missing`), and
  ` - factory: installed` or ` - factory: not-installed` from its `factory` field. Their checkouts are read-only for
  every agent: the worker's edit hook refuses writes there and the roles say so. Never paste a remote or an account. The `Context <name>: <path> at <sha> (<ref>)` lines of `job <id> prompt` come before that local folder: they name a read-only worktree of the related repository pinned at its base commit, and an agent reads that repository there. `job run-mode` and `job new` sweep the context worktrees of finished or vanished jobs.
