// Temp folders for tests. `tempDir(prefix)` is `mkdtempSync(join(tmpdir(), prefix))` plus a promise: the folder is removed when
// the process exits. Each test file runs in its own process under `node --test`, so a file never leaves its folders behind, and
// the synchronous cleanup runs on a failing test or an uncaught error too.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Known limit: a process killed by SIGKILL or by a test-runner timeout never runs its exit handler and leaves its folders.
const made = new Set();
let armed = false;

export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  if (!armed) {
    armed = true;
    process.on('exit', () => {
      for (const d of made) {
        try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort: never turn a green run red */ }
      }
    });
  }
  return dir;
}
