// Decisions without a check: an accepted ADR names the check that keeps it true with a line `Enforced by: <path or command>`.
// `adrsWithoutCheck` is pure (the file lookup is injected); `repoAdrs` reads the repository's tracked ADRs from the working tree.
// Advice for a person (`eminzo init checks`, `eminzo doctor`): never job input, never a gate.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAdr, selectGuides } from './guidance.js';
import { run } from './util.js';

const PATH_EXT = /\.(?:[cm]?[jt]sx?|py|sh|json|ya?ml|toml|xml|gradle|kts|java|kt|go|rb|rs|md|cfg|ini|conf)$/i;

/** Whether an `Enforced by` value names a file of the repository (a `/` or a known extension, no spaces) rather than a command. */
const looksLikePath = (value) => !/\s/.test(value) && !/^[a-z][a-z0-9+.-]*:/i.test(value) && (value.includes('/') || PATH_EXT.test(value));

/**
 * The accepted ADRs that have no check: no `Enforced by:` line, or a value that looks like a repository path that does not exist.
 * A command value (`npm run lint:arch`) is accepted as is. `exists(path)` takes a repository-relative path.
 * @param {{ adrs: { file: string, title: string, status: string, enforcedBy: string | null }[], exists: (path: string) => boolean }} input
 * @returns {{ title: string, file: string, reason: string }[]}
 */
export function adrsWithoutCheck({ adrs, exists }) {
  const out = [];
  for (const { file, title, status, enforcedBy } of adrs) {
    if (status !== 'accepted') continue;
    if (!enforcedBy) out.push({ title, file, reason: 'no Enforced by line' });
    else if (looksLikePath(enforcedBy) && !exists(enforcedBy.replace(/^(?:\.\/)+/, ''))) out.push({ title, file, reason: `Enforced by path not found: ${enforcedBy}` });
  }
  return out;
}

/** The ADRs under the tracked files of `root` (git ls-files), parsed from the working tree. `[]` outside a repository. */
export function repoAdrs(root) {
  const res = run('git', ['ls-files'], { cwd: root });
  if (res.error || res.status !== 0) return [];
  const { adrs } = selectGuides(res.stdout.split('\n').filter(Boolean));
  const out = [];
  for (const file of adrs) {
    let text;
    try { text = readFileSync(join(root, file), 'utf8'); } catch { continue; }
    out.push({ file, ...parseAdr(text, file) });
  }
  return out;
}

/** `{ accepted, missing }` for the repository at `root`: how many accepted ADRs there are and which have no check. */
export function adrCheckStatus(root) {
  const adrs = repoAdrs(root);
  return { accepted: adrs.filter((a) => a.status === 'accepted').length, missing: adrsWithoutCheck({ adrs, exists: (p) => existsSync(join(root, p)) }) };
}
