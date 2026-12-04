// factory/bin/nudge <job-id> [--full]: runs factory/checks.sh in the job's worktree, by hand. No agent
// runs it: the builder runs only its targeted tests and the gate runs the full checks.
//
// Modes: `nudge <job-id>` runs the checks focused (FACTORY_CHECK_MODE=focused, FACTORY_CHANGED_FILES, the
// file listing the paths changed against the base, and FACTORY_BASE, where the branch left the base, for a
// checks.sh that uses them); `nudge <job-id> --full` runs everything. A checks.sh that ignores the variables
// runs everything either way. When the changed files cannot be computed the nudge runs full.
//
// Every call runs the checks: nothing is remembered between calls and nothing is counted.
// `checks.max_runs_per_round` in factory/config.json is still accepted and ignored. On failure the full log
// is kept in nudge.log in the job folder. The gate never reads anything the nudge writes.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { changedFiles, mergeBase } from './check-stamp.js';
import { runChecks } from './gate.js';
import { JOB_ID, baseRef, factoryRoot, isMain, loadConfig, runCli, tail, writeAtomic } from './util.js';

// Exit codes: 0 checks pass, 2 checks failed, 64 bad usage, unknown job or no worktree.
const EXIT_FAIL = 2;
const EXIT_USAGE = 64;

function main(args = []) {
  const full = args.includes('--full');
  const rest = args.filter((a) => a !== '--full');
  const id = rest[0];
  if (id === undefined || !JOB_ID.test(id) || rest.length > 1) {
    process.stderr.write('usage: nudge <job-id> [--full]\n');
    return EXIT_USAGE;
  }

  let root;
  let job;
  try {
    root = factoryRoot();
    job = JSON.parse(readFileSync(join(root, 'factory/jobs', id, 'job.json'), 'utf8'));
  } catch {
    process.stderr.write(`factory nudge: no job ${id}\n`);
    return EXIT_USAGE;
  }
  if (typeof job.worktree !== 'string' || !existsSync(job.worktree)) {
    process.stderr.write(`factory nudge: job ${id} has no worktree to check\n`);
    return EXIT_USAGE;
  }
  return runAndReport({ root, job, full, logFile: join(root, 'factory/jobs', id, 'nudge.log') });
}

const CHANGED_PREFIX = 'factory-changed-';
const STALE_CHANGED = 24 * 60 * 60 * 1000;

/**
 * Removes the changed-files folders a killed nudge left in the temp dir (SIGTERM and SIGINT skip the
 * `finally` while the checks run, and a signal handler cannot run while this process waits on them).
 */
function sweepStaleChangedFolders() {
  try {
    for (const name of readdirSync(tmpdir())) {
      if (!name.startsWith(CHANGED_PREFIX)) continue;
      const dir = join(tmpdir(), name);
      if (Date.now() - statSync(dir).mtimeMs > STALE_CHANGED) rmSync(dir, { recursive: true, force: true });
    }
  } catch { /* best effort */ }
}

/** The focused run's options: the changed-files list in a throwaway folder (`cleanup` removes it), or {} (full) when it cannot be made. */
function focusedOptions(root, job) {
  const none = { options: {}, cleanup() {} };
  sweepStaleChangedFolders();
  try {
    const found = changedFiles(job.worktree, baseRef(loadConfig(root)).base);
    if (found.reason) {
      process.stderr.write(`factory nudge: ${found.reason}; running the full checks.\n`);
      return none;
    }
    const tmp = mkdtempSync(join(tmpdir(), CHANGED_PREFIX));
    const file = join(tmp, 'changed-files.txt');
    try {
      writeFileSync(file, found.files.map((f) => `${f}\n`).join(''));
    } catch (err) {
      rmSync(tmp, { recursive: true, force: true });
      throw err;
    }
    return { options: { mode: 'focused', changedFiles: file }, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
  } catch {
    return none;
  }
}

/** What FACTORY_BASE is for this job's checks: where its branch left the base, or null (a job that fixes the base, or no merge-base). */
function scopeBase(root, job) {
  if (job.base_fix) return null;
  return mergeBase(job.worktree, baseRef(loadConfig(root)).base);
}

function runAndReport({ root, job, full, logFile }) {
  const focus = full ? { options: {}, cleanup() {} } : focusedOptions(root, job);
  let base = null;
  try {
    if (!full) base = scopeBase(root, job); // --full runs every project: no scope
  } catch { /* no config or no base: everything runs */ }
  let result;
  try {
    // A focused nudge sets FACTORY_BASE only (it also sees uncommitted and untracked files, so there is no head to name); a full one sets nothing.
    result = runChecks(root, job.worktree, { ...focus.options, scope: { base: base ?? undefined } });
  } finally {
    focus.cleanup();
  }
  const { code, output } = result;
  if (code === 0) return 0;
  let logged = true;
  try {
    writeAtomic(logFile, output);
  } catch (err) {
    logged = false;
    process.stderr.write(`factory nudge: ${err.message}\n`);
  }
  process.stderr.write(
    `factory nudge: factory/checks.sh failed (exit ${code}) in ${job.worktree}.\n`
    + (logged ? `Full log: ${logFile}\n\n` : '\n')
    + `${tail(output, 60)}\n`,
  );
  return EXIT_FAIL;
}

if (isMain(import.meta.url)) runCli(main);
