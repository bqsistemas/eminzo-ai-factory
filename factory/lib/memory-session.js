// The memory tools of `eminzo mcp` (ADR 0003): what the agents ask for on demand, read-only, from the same projects and with the
// same cleaning and caps as the job's pinned read. A search is one `engram search` per level (async, so the server keeps serving);
// an entry by id goes through ONE long-lived `engram mcp --tools=core` child per project, reused across calls, restarted when it
// dies, bounded by a timeout on every call, with stderr ignored and killed when the server exits.
import { spawn as nodeSpawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { effectiveConfig } from './util.js';
import { MAX_ENTRY_CHARS, MEMORY_TIMEOUT_MS, SKIP, capText, cleanLine, engramOptions, isUnknownProject, parseObservation, projectOf, parseSearch, sourceOf, usable } from './memory.js';
import { LEVEL_LIMITS, memoryScope, settle } from './memory-levels.js';
import { homeOf } from './sync-local.js';
import { ToolError } from './mcp/protocol.js';

const MAX_OUTPUT = 1024 * 1024;
const MAX_RESULTS = 8;
const LEVELS = ['repo', 'product', 'workspace'];
const SNIPPET_CHARS = 200;
const rpc = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) });

/** The words to search for: plain words, no engram operators, at most 12 and 400 characters. */
function wordsOf(query) {
  const words = (String(query).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).map((w) => w.slice(0, 40)).filter((w) => !SKIP.has(w));
  const out = [];
  for (const w of new Set(words)) {
    if (out.length === 12 || out.join(' ').length + w.length + 1 > 400) break;
    out.push(w);
  }
  return out.join(' ');
}

/** One bounded async run (the server must keep answering other requests meanwhile): `{ stdout }` or throws a ToolError. */
function runAsync(spawn, path, args, options, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    let out = '';
    let err = '';
    let done = false;
    const end = (fn, value) => { if (done) return; done = true; clearTimeout(timer); child?.kill('SIGKILL'); fn(value); };
    const timer = setTimeout(() => end(reject, new ToolError(`engram ${args[0]} timed out after ${timeoutMs} ms`)), timeoutMs);
    try {
      child = spawn(path, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
    } catch (e) { return end(reject, new ToolError(`cannot run engram: ${e.message}`)); }
    child.stderr?.on('data', (d) => { if (err.length < 2000) err += d; });
    child.stdout.on('data', (d) => { out += d; if (out.length > MAX_OUTPUT) end(reject, new ToolError(`engram ${args[0]} printed more than ${MAX_OUTPUT} characters`)); });
    child.on('error', (e) => end(reject, new ToolError(`cannot run engram: ${e.message}`)));
    child.on('close', (code) => (code === 0 ? end(resolve, out) : args[0] === 'search' && isUnknownProject(err, projectOf(args)) ? end(resolve, '') : end(reject, new ToolError(`engram ${args[0]} failed (exit ${code})`))));
  });
}

/** One long-lived `engram mcp` process for a project: requests by id, a timeout on each, every pending call failed when it exits. */
class McpChild {
  constructor({ spawn, path, project, options }) {
    this.pending = new Map();
    this.nextId = 2;
    this.alive = true;
    // Resolved when `initialize` was answered: no call is sent before.
    this.ready = new Promise((resolve) => { this.markReady = resolve; });
    const proc = spawn(path, ['mcp', '--tools=core', '--project', project], { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true });
    this.proc = proc;
    const gone = (why) => {
      this.alive = false;
      for (const { reject, timer } of this.pending.values()) { clearTimeout(timer); reject(new ToolError(why)); }
      this.pending.clear();
    };
    proc.on('error', (err) => gone(`engram mcp: ${err.message}`));
    proc.on('exit', () => gone('engram mcp stopped'));
    proc.stdin.on('error', () => {});
    proc.unref?.();
    createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id === 1) return this.markReady();
      const waiting = this.pending.get(msg?.id);
      if (!waiting) return;
      this.pending.delete(msg.id);
      clearTimeout(waiting.timer);
      waiting.resolve(msg);
    });
    proc.stdin.write(`${rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'eminzo', version: '0' } })}\n${rpc(null, 'notifications/initialized')}\n`);
  }

  /** The response of one tool call (sent after the child answered `initialize`, inside the same timeout); a call that passes `timeoutMs` kills the child, so the next call starts a fresh one. */
  call(name, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new ToolError('engram mcp stopped'));
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.kill();
        reject(new ToolError(`engram mcp timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ready.then(() => { if (this.alive && this.pending.has(id)) this.proc.stdin.write(`${rpc(id, 'tools/call', { name, arguments: args })}\n`); });
    });
  }

  kill() {
    this.alive = false;
    try { this.proc.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/** `entry.content` as the agents see it: cleaned, capped like memory.md (1500 characters per entry), every line quoted. */
function quoted(title, content) {
  const clean = String(content).split(/\r?\n/).map(cleanLine);
  const { text, cut } = capText(clean.join('\n'), MAX_ENTRY_CHARS - 2 * clean.length - 18);
  return { content: [...text.split('\n').map((l) => `> ${l}`), ...(cut ? ['> (truncated)'] : [])].join('\n'), truncated: cut, title: cleanLine(String(title)).slice(0, 160) };
}

/**
 * The two read-only memory tools' engine for one `eminzo mcp` server. Nothing starts until the first call.
 * @returns {{ search(args: { query: string, limit?: number }): Promise<object>, get(args: { id: number }): Promise<object>, close(): void }}
 */
export function createMemorySession({ root, home, env = process.env, spawn = nodeSpawn, timeoutMs = MEMORY_TIMEOUT_MS } = {}) {
  const children = new Map();
  let closed = false;

  /** The engram status and the projects this repository may read, or a ToolError saying why not. */
  function open() {
    if (closed) throw new ToolError('the memory session is closed');
    const u = usable({ root, home, env });
    if (!u.status) {
      throw new ToolError(u.state === 'off'
        ? 'memory is off (memory.enabled is false), so there is nothing to read; work from intake.md and the repository'
        : `memory is not available: ${u.problem ?? u.state}`);
    }
    let config;
    try { config = effectiveConfig(root, { warn: () => {} }).config; } catch (err) { throw new ToolError(`cannot read the factory config: ${err.message}`); }
    const scope = memoryScope({ config, env });
    if (!scope.repo) throw new ToolError('this repository has no GitHub slug in its config, so it has no memory project');
    const projects = { repo: scope.repo, product: scope.product?.project, workspace: scope.workspace?.project };
    return { status: u.status, projects, options: engramOptions({ home: home ?? homeOf(env), env, timeoutMs }) };
  }

  const childFor = (ctx, project) => {
    let child = children.get(project);
    if (!child?.alive) {
      try { child = new McpChild({ spawn, path: ctx.status.path, project, options: ctx.options }); } catch (err) { throw new ToolError(`cannot start engram mcp: ${err.message}`); }
      children.set(project, child);
    }
    return child;
  };

  return {
    async search({ query, limit = MAX_RESULTS }) {
      const ctx = open();
      const words = wordsOf(query);
      if (!words) return { results: [], levels: Object.keys(ctx.projects).filter((l) => ctx.projects[l]) };
      const n = Math.max(1, Math.min(MAX_RESULTS, limit));
      const all = [];
      const failures = [];
      const levels = LEVELS.filter((l) => ctx.projects[l]);
      for (const level of levels) {
        let stdout;
        try { stdout = await runAsync(spawn, ctx.status.path, ['search', words, '--project', ctx.projects[level], '--limit', String(Math.min(n, LEVEL_LIMITS[level])), '--match', 'any'], ctx.options, timeoutMs); } catch (err) { failures.push(`${level}: ${err.message}`); continue; }
        // Only entries whose own footer names the project asked for.
        all.push(...parseSearch(stdout).filter((r) => r.project === ctx.projects[level]).map((r) => ({ ...r, level })));
      }
      if (failures.length === levels.length) throw new ToolError(failures[0]);
      const results = settle(all).results.slice(0, n).map((r) => ({
        id: r.id,
        level: r.level,
        kind: r.kind,
        job: r.job,
        title: cleanLine(r.title).slice(0, 160),
        date: r.date,
        ...(r.overridden ? { overridden: r.overridden } : {}),
        snippet: capText(r.content.split('\n').filter((l) => !/^Source: /.test(l)).map(cleanLine).join(' ').replace(/\s+/g, ' ').trim(), SNIPPET_CHARS).text,
      }));
      return { results, levels, ...(failures.length ? { skipped: failures } : {}) };
    },

    async get({ id }) {
      const ctx = open();
      let failure = null;
      for (const level of LEVELS) {
        const project = ctx.projects[level];
        if (!project) continue;
        // A level whose child fails (stopped, timed out, could not start) is recorded and the next level is still read; each call keeps its own timeout.
        let res;
        try { res = await childFor(ctx, project).call('mem_get_observation', { id }, timeoutMs); } catch (err) { failure ??= err; continue; }
        if (res.error || res.result?.isError) continue;
        let raw;
        try { raw = JSON.parse(res.result.content[0].text).result; } catch { continue; }
        const content = parseObservation(raw, id, project);
        if (typeof content !== 'string') continue;
        const title = /^#\d+ \[[^\]\n]*\] ([^\n]*)\n/.exec(String(raw))?.[1] ?? '';
        return { id, level, project, ...sourceOf(content), ...quoted(title, content) };
      }
      throw failure ?? new ToolError(`no entry #${id} in the memory of this repository`);
    },

    close() {
      closed = true;
      for (const child of children.values()) child.kill();
      children.clear();
    },
  };
}
