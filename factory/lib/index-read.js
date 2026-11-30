// The read-only reader of the local job index (see index-db.js, which owns and writes it). The product view and the
// machine activity read through here: it opens the file read-only, so it NEVER creates the file or its folder, never
// migrates and never drops anything, whatever state the file is in. When the index cannot be read it says why
// instead of throwing: `{ available: false, reason }` with reason `off` (no path), `missing` (no file yet), `no-sqlite`
// (this Node has no node:sqlite), `busy` (another process holds the file longer than a quarter of a second), `schema` (not an index of this engine's version: older or newer, to be rebuilt by
// `eminzo job index rebuild`, or written by a newer engine) or `error`.
// Imports stay literal (the desktop vendors this file's static import closure). Node 22.13+ (node:sqlite).
import { existsSync } from 'node:fs';

import { SCHEMA_VERSION, indexPath, requireSqlite } from './index-db.js';

const BUSY_MS = 250;

/**
 * Runs `fn(db)` on a read-only connection and returns `{ available: true, change_counter, value }`, or
 * `{ available: false, reason }`. `loadSqlite` is for tests. Never throws.
 */
export function readIndex(path = indexPath(), fn, { loadSqlite = requireSqlite } = {}) {
  if (!path) return { available: false, reason: 'off' };
  if (!existsSync(path)) return { available: false, reason: 'missing' };
  let DatabaseSync;
  try {
    ({ DatabaseSync } = loadSqlite());
  } catch {
    return { available: false, reason: 'no-sqlite' };
  }
  let db = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`); // short: this runs in the desktop's main process, so a busy index is reported, not waited for
    const hasMeta = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
    const stored = hasMeta ? Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value) : null;
    if (stored !== SCHEMA_VERSION) return { available: false, reason: 'schema' };
    const counter = Number(db.prepare("SELECT value FROM meta WHERE key = 'change_counter'").get()?.value ?? 0);
    return { available: true, change_counter: counter, value: fn(db) };
  } catch (err) {
    return { available: false, reason: /locked|busy/i.test(String(err?.message)) ? 'busy' : 'error' };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}
