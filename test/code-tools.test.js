// The agents' read-only code tools (ADR 0002): code_explore, code_callers and code_impact in the existing `eminzo mcp`
// server, answered by the managed CodeGraph through the same resolver and env flags as the engine's index.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runQuery, QUERY_MAX_BYTES } from '../factory/lib/code-index.js';
import { factoryTools } from '../factory/lib/mcp/tools.js';
import { createMcpServer } from '../factory/lib/mcp/protocol.js';
import { installed } from './helpers/fake-codegraph.js';
import { tempDir } from './helpers/tmp.js';

const ID = '007-header';
const envOf = (home, extra = {}) => ({ HOME: home, PATH: process.env.PATH, ...extra });

/** A factory root with the switch on or off, and a job whose worktree has (or lacks) an index. */
function factory({ enabled = true, index = true, job = true } = {}) {
  const root = tempDir('ct-root-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ code_index: { enabled } }));
  const wt = join(root, '.worktrees', ID);
  mkdirSync(wt, { recursive: true });
  if (index) { mkdirSync(join(wt, '.codegraph'), { recursive: true }); writeFileSync(join(wt, '.codegraph/codegraph.db'), 'db'); }
  if (job) { mkdirSync(join(root, 'factory/jobs', ID), { recursive: true }); writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), JSON.stringify({ issue: 7, worktree: wt })); }
  return { root, wt };
}

const CALLERS = JSON.stringify({
  symbol: 'greet', targets: [{ name: 'greet', kind: 'function', filePath: 'a.js', startLine: 1 }], ambiguous: false, total: 1, limit: 20, truncated: false,
  definitions: [{ edges: ['huge'], callers: [] }],
  callers: [{ name: 'main', kind: 'function', filePath: 'b.js', startLine: 2, relationships: ['calls'], lines: [2], recursive: false }],
});

describe('runQuery', { concurrency: true }, () => {
  const run = async (over = {}) => {
    const fake = installed();
    const { root, wt } = factory();
    const res = await runQuery({ kind: 'callers', input: 'greet', worktree: wt, root, env: envOf(fake.home, over.env), ...over.opts });
    return { res, fake, wt, root };
  };

  test('runs the resolved script with node, the subcommand, the worktree and the env flags; never a shell', async () => {
    const { res, fake, wt } = await run({ env: { FAKE_STDOUT: CALLERS } });
    assert.equal(res.ok, true);
    const [call] = fake.calls();
    assert.equal(call.script, realpathSync(fake.real));
    assert.equal(call.execPath, process.execPath);
    assert.deepEqual(call.argv, ['callers', 'greet', '-p', wt, '-j']);
    assert.equal(call.cwd, realpathSync(wt));
    assert.equal(call.env.CODEGRAPH_NO_DAEMON, '1');
    assert.equal(call.env.CODEGRAPH_TELEMETRY, '0');
    assert.equal(call.env.DO_NOT_TRACK, '1');
  });

  test('callers and impact ask for JSON and keep only the compact part; explore is plain text', async () => {
    const callers = (await run({ env: { FAKE_STDOUT: CALLERS } })).res;
    const parsed = JSON.parse(callers.text);
    assert.deepEqual(Object.keys(parsed).sort(), ['ambiguous', 'callers', 'symbol', 'targets', 'total', 'truncated']);
    const fake = installed();
    const { root, wt } = factory();
    const explore = await runQuery({ kind: 'explore', input: 'greet helper', worktree: wt, root, env: envOf(fake.home, { FAKE_STDOUT: 'Found 2 symbols' }) });
    assert.equal(explore.text, 'Found 2 symbols');
    assert.deepEqual(fake.calls()[0].argv, ['explore', 'greet helper', '-p', wt]);
    const impact = await runQuery({ kind: 'impact', input: 'a.js', worktree: wt, root, env: envOf(fake.home, { FAKE_STDOUT: JSON.stringify({ symbol: 'a.js', depth: 2, nodeCount: 2, affected: [{ name: 'b.js' }], definitions: ['x'] }) }) });
    assert.deepEqual(Object.keys(JSON.parse(impact.text)).sort(), ['affected', 'depth', 'nodeCount', 'symbol']);
    assert.deepEqual(fake.calls()[1].argv, ['impact', 'a.js', '-p', wt, '-j']);
  });

  test('node reads one symbol as plain text, by name only', async () => {
    const fake = installed();
    const { root, wt } = factory();
    const res = await runQuery({ kind: 'node', input: 'greet', worktree: wt, root, env: envOf(fake.home, { FAKE_STDOUT: '**greet** (function)' }) });
    assert.deepEqual([res.ok, res.text], [true, '**greet** (function)']);
    assert.deepEqual(fake.calls()[0].argv, ['node', 'greet', '-p', wt]);
    for (const input of ['src/a.js', '../../etc/hosts', 'a\\b', '..']) {
      const bad = await runQuery({ kind: 'node', input, worktree: wt, root, env: envOf(fake.home) });
      assert.deepEqual([bad.ok, bad.state], [false, 'invalid'], input);
    }
    assert.equal(fake.calls().length, 1);
  });

  test('output that is not JSON (symbol not found) is returned as text', async () => {
    const { res } = await run({ env: { FAKE_STDOUT: 'Symbol "nope" not found' } });
    assert.equal(res.ok, true);
    assert.equal(res.text, 'Symbol "nope" not found');
  });

  test('output over the cap is cut with a note', async () => {
    const { res } = await run({ env: { FAKE_BYTES: String(QUERY_MAX_BYTES * 3) } });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(res.text) <= QUERY_MAX_BYTES + 200);
    assert.match(res.text, /truncated/);
  });

  test('arguments that could reach another subcommand or flag are refused before anything runs', async () => {
    const fake = installed();
    const { root, wt } = factory();
    for (const input of ['-h', '--json', '--path', '-p', '', '   ', 'a\0b', 'x'.repeat(600), 42, null]) {
      const res = await runQuery({ kind: 'callers', input, worktree: wt, root, env: envOf(fake.home) });
      assert.equal(res.ok, false, String(input));
      assert.equal(res.state, 'invalid');
    }
    assert.equal((await runQuery({ kind: 'init', input: 'x', worktree: wt, root, env: envOf(fake.home) })).state, 'invalid');
    assert.equal((await runQuery({ kind: 'uninit', input: 'x', worktree: wt, root, env: envOf(fake.home) })).state, 'invalid');
    assert.deepEqual(fake.calls(), []);
  });

  test('switched off: nothing runs and the tools folder is never read', async () => {
    const fake = installed();
    const { root, wt } = factory({ enabled: false });
    const find = () => { throw new Error('read the tools folder'); };
    const res = await runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(fake.home), find });
    assert.deepEqual([res.ok, res.state], [false, 'off']);
    assert.match(res.problem, /grep/);
    assert.deepEqual(fake.calls(), []);
  });

  test('not installed: missing, and the problem says to use grep', async () => {
    const { root, wt } = factory();
    const res = await runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(tempDir('ct-empty-')) });
    assert.deepEqual([res.ok, res.state], [false, 'missing']);
    assert.match(res.problem, /grep/);
  });

  test('no index in that worktree: noindex, and nothing runs', async () => {
    const fake = installed();
    const { root, wt } = factory({ index: false });
    const res = await runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(fake.home) });
    assert.deepEqual([res.ok, res.state], [false, 'noindex']);
    assert.match(res.problem, /grep/);
    assert.deepEqual(fake.calls(), []);
  });

  test('a non-zero exit is a failure with the message', async () => {
    const { res } = await run({ env: { FAKE_EXIT: '1', FAKE_STDOUT: 'CodeGraph not initialized' } });
    assert.deepEqual([res.ok, res.state], [false, 'failed']);
    assert.match(res.problem, /exit 1/);
    assert.match(res.problem, /not initialized/);
    assert.match(res.problem, /grep/);
  });

  test('a hang is killed at the timeout', async () => {
    const { res } = await run({ env: { FAKE_MODE: 'hang' }, opts: { timeoutMs: 300 } });
    assert.deepEqual([res.ok, res.state], [false, 'failed']);
    assert.match(res.problem, /timed out/);
  });

  test('it is async: the event loop keeps turning while the query runs, and the hang is killed at the timeout', async () => {
    const fake = installed();
    const { root, wt } = factory();
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 20);
    const pending = runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(fake.home, { FAKE_MODE: 'hang' }), timeoutMs: 500 });
    assert.ok(pending instanceof Promise);
    const res = await pending;
    clearInterval(timer);
    assert.ok(ticks >= 5, `timers fired while the query ran (${ticks})`);
    assert.deepEqual([res.ok, res.state], [false, 'failed']);
    assert.match(res.problem, /timed out/);
  });

  test('a huge output is cut while it streams, without waiting for the process to end', async () => {
    const fake = installed();
    const { root, wt } = factory();
    const res = await runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(fake.home, { FAKE_BYTES: String(40 * 1024 * 1024) }) });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(res.text) <= QUERY_MAX_BYTES + 200);
  });

  test('a timeout kills the whole process group: a grandchild does not outlive it', { skip: process.platform === 'win32' }, async () => {
    const fake = installed();
    const { root, wt } = factory();
    const pidFile = join(fake.home, 'grandchild.pid');
    const res = await runQuery({ kind: 'explore', input: 'x', worktree: wt, root, env: envOf(fake.home, { FAKE_MODE: 'hang', FAKE_GRANDCHILD: pidFile }), timeoutMs: 1500 });
    assert.match(res.problem, /timed out/);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.ok(pid > 0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const alive = (() => { try { process.kill(pid, 0); return true; } catch { return false; } })();
    if (alive) process.kill(pid, 'SIGKILL');
    assert.equal(alive, false, 'the grandchild is gone');
  });

  test('impact takes a symbol or a repo-relative path only: absolute paths, drive letters, backslashes and .. segments are refused', async () => {
    const fake = installed();
    const { root, wt } = factory();
    for (const input of ['/etc/hosts', '/tmp/x.js', 'C:\\x\\a.js', 'c:/x/a.js', 'src\\a.js', '../x/a.js', 'src/../../a.js', '..']) {
      const res = await runQuery({ kind: 'impact', input, worktree: wt, root, env: envOf(fake.home) });
      assert.deepEqual([res.ok, res.state], [false, 'invalid'], input);
    }
    assert.deepEqual(fake.calls(), []);
    for (const input of ['greet', 'src/a.js', 'Foo.bar', 'a..b.js']) {
      assert.equal((await runQuery({ kind: 'impact', input, worktree: wt, root, env: envOf(fake.home) })).ok, true, input);
    }
  });
});

// Alone in its suite: the limit is shared by every query of the process, so no other test may hold a slot meanwhile.
describe('query slots', () => {
  test('at most two codegraph children run at once; the others wait and all are answered', async () => {
    const fake = installed();
    const { root, wt } = factory();
    let live = 0;
    let peak = 0;
    const counting = (file, args, options) => {
      const child = spawn(file, args, options);
      live += 1;
      peak = Math.max(peak, live);
      child.on('close', () => { live -= 1; });
      return child;
    };
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => runQuery({ kind: 'explore', input: `q${n}`, worktree: wt, root, spawn: counting, env: envOf(fake.home, { FAKE_STDOUT: 'ok', FAKE_SLEEP: '250' }) })));
    assert.deepEqual(results.map((r) => r.ok), [true, true, true, true, true]);
    assert.equal(peak, 2);
  });
});

describe('code tools in the MCP server', { concurrency: true }, () => {
  const server = (f, fake, extra = {}) => createMcpServer({ name: 't', version: '0', tools: factoryTools({ root: f.root, home: fake.home, env: envOf(fake.home, extra) }) });
  const call = async (srv, name, args) => (await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;

  test('the server answers another request while a code query is still running', async () => {
    const { PassThrough } = await import('node:stream');
    const { serveStdio } = await import('../factory/lib/mcp/protocol.js');
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    const srv = createMcpServer({ name: 't', version: '0', tools: [
      { name: 'slow', description: 'd', inputSchema: { type: 'object', properties: {} }, annotations: {}, validate: () => [], run: async () => { await slow; return { done: true }; } },
      { name: 'fast', description: 'd', inputSchema: { type: 'object', properties: {} }, annotations: {}, validate: () => [], run: () => ({ fast: true }) },
    ] });
    const input = new PassThrough();
    const output = new PassThrough();
    const seen = [];
    output.on('data', (d) => seen.push(...String(d).trim().split('\n').map((l) => JSON.parse(l).id)));
    const served = serveStdio(srv, { input, output });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow', arguments: {} } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fast', arguments: {} } })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(seen, [2], 'the fast call is answered while the slow one waits');
    release();
    input.end();
    await served;
    assert.deepEqual(seen, [2, 1]);
  });

  test('serveStdio survives a response that cannot be written and answers the next request', async () => {
    const { PassThrough } = await import('node:stream');
    const { serveStdio } = await import('../factory/lib/mcp/protocol.js');
    const answers = [{ jsonrpc: '2.0', id: 1, result: 1n }, { jsonrpc: '2.0', id: 2, result: 'ok' }, { jsonrpc: '2.0', id: 3, result: 'ok' }];
    const srv = { handle: async (m) => answers[m.id - 1] };
    const input = new PassThrough();
    const output = new PassThrough();
    const seen = [];
    let writes = 0;
    const realWrite = output.write.bind(output);
    output.write = (chunk) => { writes += 1; if (writes === 1) throw new Error('EPIPE'); return realWrite(chunk); };
    output.on('data', (d) => seen.push(...String(d).trim().split('\n').map((l) => JSON.parse(l).id)));
    const logs = [];
    const served = serveStdio(srv, { input, output, log: (t) => logs.push(t) });
    for (const id of [1, 2, 3]) input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' })}\n`);
    input.end();
    await served;
    assert.deepEqual(seen, [3], 'request 1 cannot be serialized and request 2 hit a failing write: request 3 is still answered');
    assert.equal(logs.length, 2);
  });

  test('tools/list offers the four, read-only, each with a job and one text argument', async () => {
    const srv = server(factory(), installed());
    const { tools } = (await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })).result;
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const [name, arg] of [['code_explore', 'query'], ['code_callers', 'symbol'], ['code_impact', 'symbol'], ['code_node', 'symbol']]) {
      const t = by[name];
      assert.ok(t, name);
      assert.equal(t.annotations.readOnlyHint, true);
      assert.equal(t.annotations.destructiveHint, false);
      assert.deepEqual(t.inputSchema.required, ['job', arg]);
      assert.match(t.inputSchema.properties.job.description, /Code index: ready/);
      assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['job', arg].sort());
      assert.equal(t.inputSchema.additionalProperties, false);
      assert.match(t.description, /start of the round/);
    }
  });

  test('a call queries the job worktree, derived from the id', async () => {
    const f = factory();
    const fake = installed();
    const res = await call(server(f, fake, { FAKE_STDOUT: CALLERS }), 'code_callers', { job: ID, symbol: 'greet' });
    assert.equal(res.isError, false);
    assert.equal(res.structuredContent.source, 'local');
    assert.match(res.structuredContent.output, /"main"/);
    assert.deepEqual(fake.calls()[0].argv.slice(0, 3), ['callers', 'greet', '-p']);
    assert.equal(fake.calls()[0].argv[3], f.wt);
  });

  test('only the exact job id is accepted: an issue number, with or without #, is refused and says where to find the id', async () => {
    const fake = installed();
    const srv = server(factory(), fake, { FAKE_STDOUT: 'ok' });
    for (const job of ['7', '#7']) {
      const res = await call(srv, 'code_explore', { job, query: 'greet' });
      assert.equal(res.isError, true, job);
      assert.match(res.content[0].text, /Code index: ready/);
    }
    assert.deepEqual(fake.calls(), []);
    assert.equal((await call(srv, 'code_explore', { job: ID, query: 'greet' })).isError, false);
  });

  test('off, missing, no index, unknown job, bad argument, failing and hanging: a tool error each, server alive', async () => {
    const msgs = [];
    const check = async (srv, name, args, re) => {
      const res = await call(srv, name, args);
      assert.equal(res.isError, true, name);
      assert.match(res.content[0].text, re);
      msgs.push(res.content[0].text);
    };
    await check(server(factory({ enabled: false }), installed()), 'code_explore', { job: ID, query: 'x' }, /grep/);
    await check(server(factory(), { home: tempDir('ct-empty-') }), 'code_callers', { job: ID, symbol: 'x' }, /grep/);
    await check(server(factory({ index: false }), installed()), 'code_impact', { job: ID, symbol: 'x' }, /grep/);
    await check(server(factory({ job: false }), installed()), 'code_impact', { job: ID, symbol: 'x' }, /no job/);
    await check(server(factory(), installed()), 'code_callers', { job: ID, symbol: '--help' }, /argument/);
    await check(server(factory(), installed(), { FAKE_EXIT: '2' }), 'code_callers', { job: ID, symbol: 'x' }, /exit 2/);
    const srv = server(factory(), installed());
    assert.equal((await call(srv, 'code_callers', { job: ID, symbol: 'x' })).isError, false);
    assert.equal(msgs.length, 6);
  });

  test('a job that is not an exact job id is refused', async () => {
    const srv = server(factory(), installed());
    const res = await call(srv, 'code_explore', { job: '../../etc', query: 'x' });
    assert.equal(res.isError, true);
  });

  test('a worktree that is a link out of the repository is not queried', async () => {
    const fake = installed();
    const f = factory({ index: false });
    const outside = tempDir('ct-out-');
    mkdirSync(join(outside, '.codegraph'));
    writeFileSync(join(outside, '.codegraph/codegraph.db'), 'db');
    const { rmSync, symlinkSync } = await import('node:fs');
    rmSync(f.wt, { recursive: true });
    symlinkSync(outside, f.wt);
    const res = await call(server(f, fake, { FAKE_STDOUT: 'x' }), 'code_explore', { job: ID, query: 'x' });
    assert.equal(res.isError, true);
    assert.deepEqual(fake.calls(), []);
  });
});
