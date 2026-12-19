// Atomic file writes: the content goes to a temporary file next to the target and is renamed over it, so a reader sees
// the old file or the new one, never half of one.
import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Writes `data` to `file` atomically. `mode` sets the permissions; without it an existing file keeps its own (default 0644). */
export function writeAtomic(file, data, { mode } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  let keep = mode;
  if (keep === undefined) {
    try { keep = statSync(file).mode & 0o7777; } catch { keep = 0o644; }
  }
  const temp = join(dirname(file), `.${basename(file)}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    writeFileSync(temp, data);
    chmodSync(temp, keep);
    renameSync(temp, file);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}
