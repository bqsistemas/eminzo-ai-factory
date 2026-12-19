// The code index (ADR 0002): the engine builds and syncs one CodeGraph index per job worktree, then agents read it.
// CodeGraph is a managed tool (ADR 0004): ~/.eminzo/tools/codegraph/<version>/, run by absolute path, never from the PATH.
// The engine ships without the CLI, so this file reads that folder and its install record (`.eminzo-tool.json`) itself:
// the same layout and the same integrity check as cli/src/tools.js `toolStatus`, kept small on purpose.
// Everything that touches the world (spawn, env) is an argument; `ensureIndex` never throws: a problem is returned.
import { spawn as spawnChild, spawnSync } from 'node:child_process';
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

export const QUERY_TIMEOUT_MS = 60 * 1000;
/** The most output a query returns to an agent; the rest is cut with a note. */
export const QUERY_MAX_BYTES = 64 * 1024;
const QUERY_MAX_ARG = 500;
const GREP_NOTE = 'this code tool failed, so fall back to grep and read';

/**
 * What each query kind runs, all read-only: CodeGraph has no write subcommand among these four. `json` asks for JSON where
 * CodeGraph has it (callers, impact; `explore` prints text only) and `keep` is the part of that JSON an agent needs: the rest
 * is edges and ids that only cost context.
 */
const QUERIES = Object.freeze({
  explore: { command: 'explore', json: false },
  // One symbol's source and its call trail, as text. A name only: a path would make it read a whole file, and `Read` does that.
  node: { command: 'node', json: false, argument: 'symbol' },
  callers: { command: 'callers', json: true, keep: ['symbol', 'targets', 'ambiguous', 'total', 'truncated', 'callers'] },
  impact: { command: 'impact', json: true, argument: 'path-or-symbol', keep: ['symbol', 'depth', 'targets', 'ambiguous', 'nodeCount', 'affected'] },
});

const pick = (object, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(object, k)).map((k) => [k, object[k]]));

/** The query text the way an agent reads it: compact JSON for callers and impact, the plain text otherwise. */
function shape(query, stdout) {
  const text = String(stdout ?? '').trim();
  if (!query.json) return text;
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? JSON.stringify(pick(parsed, query.keep)) : text;
  } catch {
    return text; // a symbol that is not found prints a sentence, not JSON
  }
}

/** The text cut to `maxBytes` (at a character boundary) with a note saying so. */
function cap(text, maxBytes, force = false) {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes && !force) return { text, truncated: false };
  const cut = buffer.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/, '');
  return { text: `${cut}\n[output truncated at ${Math.round(maxBytes / 1024)} KB: ask for something narrower]`, truncated: true };
}

/** What `runQuery` refuses in a path-like argument: absolute paths, drive letters, backslashes and `..` segments. */
const outsidePath = (text) => text.startsWith('/') || /^[A-Za-z]:/u.test(text) || text.includes('\\') || text.split('/').includes('..');

const STDERR_LIMIT = 64 * 1024;
/** At most this many codegraph children at once for the agents' queries; the rest wait their turn (the slot is handed over, never raced). */
export const MAX_CONCURRENT_QUERIES = 2;
const KILL_GRACE_MS = 2000;
let activeQueries = 0;
const waitingQueries = [];

async function withQuerySlot(fn) {
  if (activeQueries >= MAX_CONCURRENT_QUERIES) await new Promise((wake) => { waitingQueries.push(wake); });
  else activeQueries += 1;
  try {
    return await fn();
  } finally {
    const next = waitingQueries.shift();
    if (next) next(); // the slot passes to the next waiter without being freed
    else activeQueries -= 1;
  }
}

/** SIGKILL to the child's whole process group on POSIX (it leads its own group), to the child alone elsewhere or when that fails. */
function killTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid) { process.kill(-child.pid, 'SIGKILL'); return; }
  } catch { /* fall back to the child */ }
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/**
 * Runs `file args` without blocking the event loop: no shell, SIGKILL at the timeout, stdout and stderr read as they stream.
 * stdout stops at MAX_BUFFER (the child is killed, `overflow`); stderr keeps the first 64 KB. Resolves once, never rejects.
 */
function execStreaming(spawn, file, args, { cwd, env, timeoutMs }) {
  return new Promise((resolveRun) => {
    let done = false;
    let out = '';
    let err = '';
    let overflow = false;
    let timedOut = false;
    let child;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolveRun({ stdout: out, stderr: err, overflow, ...result });
    };
    try {
      child = spawn(file, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (error) {
      return finish({ error });
    }
    // On timeout the whole group is killed; the answer waits for the child to close (a short grace at most).
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      setTimeout(() => finish({ timedOut: true }), KILL_GRACE_MS).unref();
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (done || overflow) return;
      out += chunk;
      if (out.length > MAX_BUFFER) { overflow = true; out = out.slice(0, MAX_BUFFER); killTree(child); finish({ status: 0 }); }
    });
    child.stderr.on('data', (chunk) => { if (err.length < STDERR_LIMIT) err += chunk; });
    child.on('error', (error) => finish({ error }));
    child.on('close', (status, signal) => finish(timedOut ? { timedOut: true } : { status, signal }));
  });
}

/**
 * One read-only CodeGraph question about an indexed worktree: `explore` an area, the `callers` of a symbol, the `impact` of
 * changing a symbol or a file path, or one `node` (a symbol's source and call trail). Async, so the MCP server keeps answering other tools meanwhile. Same resolver and env flags as `ensureIndex`: `node <the real script>`, never the PATH
 * or a shell, the index only read. The input is one plain argument: not empty, no control characters, never starting with `-`,
 * so it cannot be taken for a flag or reach another subcommand; `node` takes a symbol name only and `impact` a symbol or a repo-relative path. Never throws.
 * @returns {{ ok: boolean, state: 'off' | 'missing' | 'noindex' | 'invalid' | 'failed' | 'ok', text: string | null, truncated: boolean, problem: string | null }}
 */
export async function runQuery({ kind, input, worktree, root = null, home, env = process.env, spawn = spawnChild, timeoutMs = QUERY_TIMEOUT_MS, maxBytes = QUERY_MAX_BYTES, platform, find } = {}) {
  const no = (state, problem) => ({ ok: false, state, text: null, truncated: false, problem });
  const query = Object.hasOwn(QUERIES, kind) ? QUERIES[kind] : null;
  if (!query) return no('invalid', `unknown query ${String(kind).slice(0, 40)}`);
  // eslint-disable-next-line no-control-regex
  if (typeof input !== 'string' || input.trim() === '' || input.length > QUERY_MAX_ARG || /[\u0000-\u001f\u007f]/u.test(input) || input.trim().startsWith('-')) {
    return no('invalid', `invalid argument: one plain ${kind === 'explore' ? 'query' : 'symbol or path'} of at most ${QUERY_MAX_ARG} characters that does not start with "-"`);
  }
  if (query.argument === 'symbol' && /[\\/]|\.\./u.test(input)) return no('invalid', 'invalid argument: a symbol name, not a path');
  if (query.argument === 'path-or-symbol' && outsidePath(input.trim())) return no('invalid', 'invalid argument: a symbol name or a path relative to the repository, without ".."');
  let status;
  try { status = codeIndexStatus({ root, home, env, platform, ...(find ? { find } : {}) }); } catch (err) { return no('failed', `cannot read the capabilities: ${err.message}; ${GREP_NOTE}`); }
  if (!status.enabled) return no('off', `the code index is switched off; ${GREP_NOTE}`);
  if (!status.available) return no('missing', `the code index is not available (${status.problem}); ${GREP_NOTE}`);
  if (!worktree || !existsSync(join(worktree, DB))) return no('noindex', `there is no code index for this worktree yet; ${GREP_NOTE}`);
  try {
    const script = realpathSync(status.path);
    const args = [script, query.command, input.trim(), '-p', worktree, ...(query.json ? ['-j'] : [])];
    const res = await withQuerySlot(() => execStreaming(spawn, process.execPath, args, { cwd: worktree, env: { ...env, ...INDEX_ENV }, timeoutMs }));
    if (res.timedOut) return no('failed', `codegraph ${query.command} timed out after ${Math.round(timeoutMs / 1000)}s; ${GREP_NOTE}`);
    if (res.error) return no('failed', `cannot run codegraph: ${res.error.message}; ${GREP_NOTE}`);
    const overflow = res.overflow;
    if (!overflow && res.status !== 0) {
      const message = tail(`${res.stderr}\n${res.stdout}`);
      return no('failed', `codegraph ${query.command} failed (exit ${res.status ?? res.signal})${message ? `: ${message}` : ''}; ${GREP_NOTE}`);
    }
    const out = cap(shape(query, res.stdout), maxBytes, overflow);
    return { ok: true, state: 'ok', text: out.text, truncated: out.truncated, problem: null };
  } catch (err) {
    return no('failed', `codegraph ${query.command} failed: ${err.message}; ${GREP_NOTE}`);
  }
}
