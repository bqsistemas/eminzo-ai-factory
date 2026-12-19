// The CLI installs itself outside the npm global folder: ~/.eminzo/cli/<version>/ holds a copy of the package (bin, src, dist, tools,
// assets), ~/.eminzo/cli/current.json says which version runs and records the sha256 of its entry file, and the launcher
// (launcher.js) runs it with any Node of 22.13 or newer. Same pattern as the managed tools (ADR 0004): stage next to the final
// folder, rename, write the record last. The current version and the one before it are kept; older ones are pruned (ADR 0005).
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { writeAtomic } from './fs-atomic.js';
import { binDir, cliDir, writeLaunchers } from './launcher.js';
import { CLI_ROOT, CliError, VERSION } from './paths.js';
import { nodeSupported } from './semver.js';

const PACKAGE_ENTRIES = ['bin', 'src', 'tools', 'assets', 'package.json', 'README.md'];
const ENTRY = 'bin/eminzo.js';
const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/;

const sha256File = (file) => {
  try { return createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { return null; }
};
export const currentFile = (home) => join(cliDir(home), 'current.json');

/** The recorded CLI install (`{ version, entry, entrySha256, node, nodeVersion, previous, installedAt }`), or null. */
export function readCurrent(home) {
  try {
    const data = JSON.parse(readFileSync(currentFile(home), 'utf8'));
    return data && typeof data.version === 'string' && typeof data.entry === 'string' ? data : null;
  } catch {
    return null;
  }
}

/** The absolute entry file of the recorded install, or null. */
export const currentEntry = (home) => {
  const cur = readCurrent(home);
  return cur ? join(cliDir(home), cur.entry) : null;
};

/**
 * Copies this package to ~/.eminzo/cli/<version>/ (when it is not there, or --force), records it and writes the launcher.
 * `dist` is the built part to copy (the package's own dist by default). Returns `{ action, version, node, previous }` where
 * action is `install`, `update`, `repair`, or `same` (nothing to do).
 */
export function selfInstall({ home, root = CLI_ROOT, dist = join(root, 'dist'), version = VERSION, force = false, dryRun = false,
  execPath = process.execPath, nodeVersion = process.versions.node, platform = process.platform, rename = renameSync }) {
  if (!SAFE_VERSION.test(version)) throw new CliError(`cannot install version "${version}": it is not a plain version`);
  const base = cliDir(home);
  if (/["\\]/.test(base) && platform !== 'win32') throw new CliError(`cannot install into ${base}: the path has a quote or a backslash`);
  const dest = join(base, version);
  const entryFile = join(dest, ENTRY);
  const cur = readCurrent(home);

  const intact = cur?.version === version && sha256File(entryFile) === cur.entrySha256 && cur.entrySha256 !== null;
  const copy = force || !intact;
  const recordedOk = intact && typeof cur.node === 'string' && existsSync(cur.node) && nodeSupported(cur.nodeVersion);
  const node = recordedOk ? cur.node : execPath;
  const recordedNodeVersion = recordedOk ? cur.nodeVersion : nodeVersion;

  const staged = copy ? join(base, `.stage-${process.pid}-${Math.random().toString(36).slice(2, 8)}`) : null;
  const previous = cur && cur.version !== version ? cur.version : (cur?.previous ?? null);
  let entrySha256 = intact ? cur.entrySha256 : null;

  if (copy && root === dest) {
    // Running from the managed copy itself: nothing to copy from; it can only be kept as it is.
    entrySha256 = sha256File(entryFile);
  } else if (copy && !dryRun) {
    try {
      mkdirSync(staged, { recursive: true });
      for (const name of PACKAGE_ENTRIES) if (existsSync(join(root, name))) cpSync(join(root, name), join(staged, name), { recursive: true, dereference: true });
      if (!existsSync(dist)) throw new CliError(`eminzo is not built (${dist} is missing); run: node ${join(CLI_ROOT, 'build.mjs')}`);
      cpSync(dist, join(staged, 'dist'), { recursive: true, dereference: true });
      entrySha256 = sha256File(join(staged, ENTRY));
      if (!entrySha256) throw new CliError(`the package has no ${ENTRY}`);
      swap(staged, dest, rename);
    } catch (err) {
      rmSync(staged, { recursive: true, force: true });
      throw err;
    }
  }

  const record = { version, entry: `${version}/${ENTRY}`, entrySha256, node, nodeVersion: recordedNodeVersion, previous };
  const same = intact && !force && cur.node === node && cur.previous === previous && cur.entry === record.entry;
  const launchers = writeLaunchers({ home, entry: entryFile, node, platform, dryRun: true });
  let action = same && !launchers.changed ? 'same' : copy ? (cur?.version === version ? 'update' : 'install') : 'repair';
  if (cur?.version !== version) action = 'install';
  if (!dryRun && platform !== 'win32') fixPermissions(home);
  if (dryRun || action === 'same') return { action, version, node, previous };

  writeLaunchers({ home, entry: entryFile, node, platform });
  if (!same || copy) writeAtomic(currentFile(home), `${JSON.stringify({ ...record, installedAt: new Date().toISOString() }, null, 2)}\n`);
  if (platform !== 'win32') fixPermissions(home);
  // The folder the running CLI lives in is never pruned, even when it is neither the current nor the previous version.
  const keep = new Set([version, previous].filter(Boolean));
  if (sameFolder(dirname(root), base)) keep.add(basename(root));
  prune(base, keep);
  return { action, version, node, previous };
}

/** Puts the staged folder in place of `dest` (kept aside until the swap worked, restored when it did not). */
function swap(staged, dest, rename) {
  if (!existsSync(dest)) { rename(staged, dest); return; }
  const old = `${staged}.old`;
  rename(dest, old);
  try {
    rename(staged, dest);
  } catch (err) {
    rename(old, dest);
    throw err;
  }
  rmSync(old, { recursive: true, force: true });
}

const realOf = (p) => { try { return realpathSync(p); } catch { return p; } };
const sameFolder = (a, b) => realOf(a) === realOf(b);
const STAGE_MAX_AGE_MS = 10 * 60_000;

/** The folders are 0755 and current.json 0644: a launcher that others can rewrite is a way to run their code as this person. POSIX only. */
export function fixPermissions(home) {
  for (const [file, mode] of [[binDir(home), 0o755], [cliDir(home), 0o755], [currentFile(home), 0o644]]) {
    try { if ((statSync(file).mode & 0o777) !== mode) chmodSync(file, mode); } catch { /* not there */ }
  }
}

/** Removes every version folder but the kept ones, and any stage a stopped install left (a stage younger than ten minutes may be a running install). */
function prune(base, keep) {
  let names = [];
  try { names = readdirSync(base, { withFileTypes: true }); } catch { return; }
  for (const e of names) {
    if (!e.isDirectory() || keep.has(e.name)) continue;
    const stage = e.name.startsWith('.stage-');
    if (stage) {
      let age = Infinity;
      try { age = Date.now() - statSync(join(base, e.name)).mtimeMs; } catch { /* gone */ }
      if (age < STAGE_MAX_AGE_MS) continue;
    }
    if (SAFE_VERSION.test(e.name) || stage) rmSync(join(base, e.name), { recursive: true, force: true });
  }
}
