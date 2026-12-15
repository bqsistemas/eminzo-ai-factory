// The lock file both the base check (factory/jobs/.base/lock, one per repository) and the checks slot
// (~/.eminzo/checks.lock, one per machine) are built on: created atomically, JSON `{pid, started, ...}`.
//
// A holder whose process is alive is never robbed, however old its lock is, unless the lock is older than `maxAgeMs`
// (a reused pid). An empty or unreadable file is a holder that died while writing it: it ages out after a minute.
// Taking over a stale lock is done on the file that was judged, never on a fresh one that replaced it.
import { lstatSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';

export const EMPTY_LOCK_MS = 60 * 1000;

export const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

const existsNoFollow = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether the lock is a dead holder's, which file that judgment is about (its inode) and what the file says.
 * @returns {{stale: boolean, ino?: number, pid?: number, held?: object}}
 */
export function lockStaleness(file, maxAgeMs) {
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return { stale: true, ino: st.ino }; // a link or a folder is never a lock this engine wrote
    let held = null;
    try { held = JSON.parse(readFileSync(file, 'utf8')); } catch { /* empty or half written */ }
    if (!Number.isInteger(held?.pid)) return { stale: Date.now() - st.mtimeMs > EMPTY_LOCK_MS, ino: st.ino };
    // A live pid can be a different process that reused the number: the holder's own run is bounded by its timeouts, so a lock older
    // than that (plus a margin) is over whatever the pid says.
    const started = Date.parse(held.started);
    const tooOld = Number.isFinite(started) && Date.now() - started > maxAgeMs;
    return { stale: !alive(held.pid) || tooOld, ino: st.ino, pid: held.pid, held };
  } catch {
    return { stale: false };
  }
}

/**
 * Takes `file`, waiting up to `waitMs` for a live holder.
 * `record` is written next to `pid` and `started`. `onWait({pid, held})` is called once, the first time it has to wait for a live holder.
 * @returns {{ok: true, release: () => void}|{ok: false, error: string}|{ok: false, busy: true, pid?: number, held?: object}}
 *   `pid` and `held` are there only when the wait ran out on a holder that was read.
 */
export function takeFileLock(file, { waitMs, pollMs, maxAgeMs, record = {}, onWait }) {
  const deadline = Date.now() + waitMs;
  let waited = false;
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, ...record, started: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      // Release only a lock that is still ours: a taken-over one belongs to somebody else by now.
      return { ok: true, release: () => { try { if (JSON.parse(readFileSync(file, 'utf8')).pid === process.pid) unlinkSync(file); } catch { /* gone */ } } };
    } catch (err) {
      if (err.code !== 'EEXIST') return { ok: false, error: err.message };
    }
    const judged = lockStaleness(file, maxAgeMs);
    if (judged.stale) {
      // Take over only the file that was judged: the same inode before and after the rename, or give it back and give up.
      const away = `${file}.stale.${process.pid}`;
      try {
        if (lstatSync(file).ino !== judged.ino) continue;
        renameSync(file, away);
        if (lstatSync(away).ino !== judged.ino) {
          if (!existsNoFollow(file)) renameSync(away, file); // it was somebody's fresh lock: put it back
          return { ok: false, busy: true };
        }
        rmSync(away, { force: true });
      } catch { /* someone else took it over */ }
      continue;
    }
    if (Date.now() >= deadline) return { ok: false, busy: true, ...(judged.pid ? { pid: judged.pid } : {}), ...(judged.held ? { held: judged.held } : {}) };
    if (!waited && typeof onWait === 'function') {
      waited = true;
      try { onWait({ pid: judged.pid, held: judged.held }); } catch { /* a progress callback never stops the lock */ }
    }
    sleep(pollMs);
  }
}

/**
 * Removes `file` only when it is a regular file (never a link) whose JSON holds `pid`: the lock of a run that is over.
 * @returns {boolean} whether it removed it
 */
export function releaseLockOf(file, pid) {
  try {
    if (!file || !Number.isInteger(pid) || !lstatSync(file).isFile()) return false;
    if (JSON.parse(readFileSync(file, 'utf8')).pid !== pid) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}
