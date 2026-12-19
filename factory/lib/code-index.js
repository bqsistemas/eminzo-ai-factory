// The code index (ADR 0002): the engine builds and syncs one CodeGraph index per job worktree, then agents read it.
// CodeGraph is a managed tool (ADR 0004): ~/.eminzo/tools/codegraph/<version>/, run by absolute path, never from the PATH.
// The engine ships without the CLI, so this file reads that folder and its install record (`.eminzo-tool.json`) itself:
// the same layout and the same integrity check as cli/src/tools.js `toolStatus`, kept small on purpose.
// Everything that touches the world (spawn, env) is an argument; `ensureIndex` never throws: a problem is returned.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { readCapabilities } from './capabilities.js';
import { homeOf } from './sync-local.js';

export const INDEX_DIR = '.codegraph';
const DB = join(INDEX_DIR, 'codegraph.db');
const MARKER = '.eminzo-tool.json';
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/** Always set on every CodeGraph process: no background daemon, no telemetry. */
export const INDEX_ENV = Object.freeze({ CODEGRAPH_NO_DAEMON: '1', CODEGRAPH_TELEMETRY: '0', DO_NOT_TRACK: '1' });

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/**
 * The managed CodeGraph on this machine: `{ available, path, version, problem }`. Never looks at the PATH.
 * The version is the one `eminzo install` pinned in `~/.eminzo/tools/codegraph/current.json`, never "the newest folder".
 */
function findTool(home, platform = process.platform) {
  const parent = join(home, '.eminzo', 'tools', 'codegraph');
  const missing = { available: false, path: null, version: null, problem: 'CodeGraph is not installed (run: eminzo install --with codegraph)' };
  let version;
  try { version = JSON.parse(readFileSync(join(parent, 'current.json'), 'utf8')).version; } catch { return missing; }
  if (typeof version !== 'string' || !VERSION.test(version)) return missing;
  const dir = join(parent, version);
  const path = join(dir, 'node_modules', '.bin', platform === 'win32' ? 'codegraph.cmd' : 'codegraph');
  const broken = (problem) => ({ available: false, path, version, problem });
  let record;
  try { record = JSON.parse(readFileSync(join(dir, MARKER), 'utf8')); } catch { return broken('incomplete install (no install record)'); }
  if (record.name !== 'codegraph' || record.version !== version) return broken('the install record does not match this version');
  if (!existsSync(path)) return broken('the CodeGraph binary is missing');
  if (typeof record.entrySha256 !== 'string') return broken('the install record has no integrity hash (integrity check failed)');
  let actual;
  try { actual = sha256(readFileSync(realpathSync(path))); } catch { return broken('the CodeGraph binary is missing'); }
  if (actual !== record.entrySha256) return broken('the binary changed since it was installed (integrity check failed)');
  return { available: true, path, version, problem: null };
}

/**
 * Whether the index is switched on and usable here. Switched off, the tools folder is never read.
 * @returns {{ enabled: boolean, available: boolean, path: string | null, version: string | null, problem: string | null }}
 */
export function codeIndexStatus({ root = null, home, env = process.env, platform, find = findTool } = {}) {
  const enabled = readCapabilities({ root, env }).code_index.enabled === true;
  if (!enabled) return { enabled, available: false, path: null, version: null, problem: null };
  return { enabled, ...find(home ?? homeOf(env), platform) };
}

/** The repository's own info/exclude (shared by its worktrees), resolved with git; null when git cannot say. */
function excludeFile(worktree, spawn) {
  const res = spawn('git', ['rev-parse', '--git-common-dir'], { cwd: worktree, encoding: 'utf8' });
  const out = res.status === 0 ? String(res.stdout).trim() : '';
  return out ? join(isAbsolute(out) ? out : resolve(worktree, out), 'info', 'exclude') : null;
}

/** Adds `.codegraph/` to the repository's info/exclude once. Never a tracked file. */
function excludeIndex(worktree, spawn) {
  const file = excludeFile(worktree, spawn);
  if (!file) return 'cannot find the git directory';
  const line = `${INDEX_DIR}/`;
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (current.split(/\r?\n/).includes(line)) return null;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`);
  return null;
}

const tail = (text) => String(text ?? '').trim().split('\n').slice(-3).join(' | ').slice(0, 300);
const MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Builds the index of `worktree` (`init`, the first time) or brings it up to date (`sync`), before a round's agents run.
 * `state` is what the job records: off (switched off), missing (not installed or not trusted), failed, ok.
 * It runs `node <the real script>` (never the `.bin` link, so a `.cmd` and a shell are never involved), with stdout dropped and
 * stderr in a temp file (no pipe a grandchild could hold open, no buffer to overflow). A failed or timed out run removes
 * `.codegraph/`, so the next entry starts clean with `init` and never syncs a half index. spawnSync kills only the child it
 * started (SIGKILL), not its own children: the async process-group kill would make every transition async (reported, not done).
 * @returns {{ ok: boolean, state: 'off' | 'missing' | 'failed' | 'ok', mode: 'init' | 'sync' | 'skipped', ms: number, problem: string | null }}
 */
export function ensureIndex({ worktree, root = null, home, env = process.env, spawn = spawnSync, timeoutMs = DEFAULT_TIMEOUT_MS, platform, find } = {}) {
  const skipped = (state, problem = null) => ({ ok: false, state, mode: 'skipped', ms: 0, problem });
  let status;
  try { status = codeIndexStatus({ root, home, env, platform, ...(find ? { find } : {}) }); } catch (err) { return skipped('failed', `cannot read the capabilities: ${err.message}`); }
  if (!status.enabled) return skipped('off');
  if (!status.available) return skipped('missing', status.problem);
  if (!worktree || !existsSync(worktree)) return skipped('failed', 'the worktree does not exist');
  const started = Date.now();
  const done = (mode, problem) => ({ ok: !problem, state: problem ? 'failed' : 'ok', mode, ms: Date.now() - started, problem });
  const mode = existsSync(join(worktree, DB)) ? 'sync' : 'init';
  const failed = (problem) => {
    rmSync(join(worktree, INDEX_DIR), { recursive: true, force: true });
    return done(mode, problem);
  };
  let scratch = null;
  let fd = null;
  try {
    const excluded = excludeIndex(worktree, spawn);
    if (excluded) return done(mode, excluded);
    const script = realpathSync(status.path);
    scratch = mkdtempSync(join(tmpdir(), 'eminzo-codegraph-'));
    const errFile = join(scratch, 'stderr');
    fd = openSync(errFile, 'w');
    const args = mode === 'init' ? ['init', '-y', '--local-only', worktree] : ['sync', '-q', worktree];
    const res = spawn(process.execPath, [script, ...args], {
      cwd: worktree, env: { ...env, ...INDEX_ENV }, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER, stdio: ['ignore', 'ignore', fd],
    });
    closeSync(fd);
    fd = null;
    if (res.error) return failed(res.error.code === 'ETIMEDOUT' ? `codegraph ${mode} timed out after ${Math.round(timeoutMs / 1000)}s` : `cannot run codegraph: ${res.error.message}`);
    if (res.status !== 0) {
      let message = '';
      try { message = tail(readFileSync(errFile, 'utf8')); } catch { /* no message */ }
      return failed(`codegraph ${mode} failed (exit ${res.status ?? res.signal})${message ? `: ${message}` : ''}`);
    }
    return done(mode, null);
  } catch (err) {
    return failed(`codegraph ${mode} failed: ${err.message}`);
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
