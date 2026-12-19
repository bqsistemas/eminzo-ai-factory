// ADR 0003, agents' side: memory_search and memory_get in `eminzo mcp`. Read-only, same projects, same cleaning and caps as the
// job's read, one long-lived `engram mcp` child per project that is reused, restarted when it dies and killed on close.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { MAX_ENTRY_CHARS } from '../factory/lib/memory.js';
import { factoryTools } from '../factory/lib/mcp/tools.js';
import { createMemorySession } from '../factory/lib/memory-session.js';
import { installedEngram } from './helpers/fake-engram.js';
import { tempDir } from './helpers/tmp.js';

const REPO = 'repo:acme:app';
const OTHER = 'repo:acme:other';
const sessions = [];
after(() => { for (const close of sessions) close(); });

/** A repository root with memory on or off, and tools wired to a fake engram home. */
function setup({ enabled = true, seed = [], env: extra = {} } = {}) {
  const fake = installedEngram({ seed });
  const root = tempDir('mem-tools-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ repo: 'https://github.com/Acme/App', memory: { enabled } }));
  const env = { HOME: fake.home, USERPROFILE: fake.home, PATH: process.env.PATH, FAKE_MCP_LIVE: '1', ...extra };
  const tools = factoryTools({ root, home: fake.home, env, memoryTimeoutMs: 10000 });
  sessions.push(() => tools.close());
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  const call = async (name, args = {}) => {
    const errors = by[name].validate(args);
    assert.deepEqual(errors, [], errors.join('; '));
    return by[name].run(args);
  };
  const fail = async (name, args) => { try { await call(name, args); } catch (err) { return err.message; } assert.fail('expected an error'); };
  return { fake, root, tools, by, call, fail };
}
const LESSON = (id, text) => ({ project: REPO, title: `Lessons (job ${id}): Imports`, content: `Source: lessons of job ${id} (factory/jobs/${id}/decision.md)\n- ${text}`, type: 'learning' });
const spawns = (fake) => fake.calls().filter((c) => c.argv[0] === 'mcp');

describe('memory_search and memory_get', { concurrency: true }, () => {
  test('both are listed, read-only, and take one plain argument each', () => {
    const { by } = setup();
    for (const name of ['memory_search', 'memory_get']) {
      assert.equal(by[name].annotations.readOnlyHint, true, name);
      assert.equal(by[name].annotations.destructiveHint, false, name);
      assert.match(by[name].description, /quoted data/i, name);
    }
    assert.deepEqual(by.memory_search.inputSchema.required, ['query']);
    assert.deepEqual(by.memory_get.inputSchema.required, ['id']);
  });

  test('a repository with no memory yet (unknown project) is an empty result, not a tool error', async () => {
    const { call, fake } = setup({ env: { FAKE_UNKNOWN_PROJECT: '1' } });
    const res = await call('memory_search', { query: 'imports' });
    assert.deepEqual(res.results, []);
    assert.ok(fake.calls().some((c) => c.argv[0] === 'search'));
  });

  test('only the exact one-line message on stderr for the asked project is empty; anything else is a tool error', async () => {
    const cases = [
      ['another project', { FAKE_SEARCH_ERR: 'engram: unknown project: repo:other:thing' }],
      ['the message plus another error', { FAKE_SEARCH_ERR: 'engram: unknown project: {project}\nengram: disk I/O error' }],
      ['the message on stdout', { FAKE_SEARCH_ERR: 'engram: unknown project: {project}', FAKE_SEARCH_ERR_ON: 'stdout' }],
    ];
    for (const [label, env] of cases) {
      const { fail } = setup({ env });
      assert.match(await fail('memory_search', { query: 'imports' }), /failed/, label);
    }
    const { call } = setup({ env: { FAKE_SEARCH_ERR: 'engram: unknown project: {project}' } });
    assert.deepEqual((await call('memory_search', { query: 'imports' })).results, []);
  });

  test('any other failing search is still a tool error', async () => {
    const { fail } = setup({ env: { FAKE_FAIL_ON: 'search' } });
    assert.match(await fail('memory_search', { query: 'imports' }), /failed/);
  });

  test('memory off: a tool error that says so, and nothing is spawned', async () => {
    const { call, fail, fake } = setup({ enabled: false, seed: [LESSON('001-a', 'sort imports')] });
    assert.match(await fail('memory_search', { query: 'imports' }), /memory is off/i);
    assert.match(await fail('memory_get', { id: 100 }), /memory is off/i);
    assert.deepEqual(fake.calls(), []);
    assert.ok(call);
  });

  test('search lists id, kind, job, title and a short snippet of this project only', async () => {
    const { call, fake } = setup({ seed: [LESSON('001-a', 'sort imports'), { project: OTHER, title: 'Lessons (job 009-z): Imports', content: 'Source: lessons of job 009-z\n- other repo imports', type: 'learning' }] });
    const res = await call('memory_search', { query: 'imports' });
    assert.equal(res.results.length, 1);
    const [r] = res.results;
    assert.equal(r.id, 100);
    assert.equal(r.kind, 'lessons');
    assert.equal(r.job, '001-a');
    assert.match(r.title, /Imports/);
    assert.match(r.snippet, /sort imports/);
    assert.ok(!JSON.stringify(res).includes('other repo'));
    assert.match(res.summary, /quoted data/i);
    assert.ok(fake.calls().every((c) => c.argv[0] !== 'save'), 'never writes');
  });

  test('search cleans control characters and bounds the snippet', async () => {
    const { call } = setup({ seed: [{ project: REPO, title: 'Lessons (job 001-a): Imports', content: `Source: lessons of job 001-a\n- a\u202e\u0000b ${'x'.repeat(2000)}`, type: 'learning' }] });
    const [r] = (await call('memory_search', { query: 'imports' })).results;
    assert.ok(!/[\u202e\u0000]/.test(r.snippet));
    assert.ok(r.snippet.length <= 300);
  });

  test('an empty query finds nothing and starts nothing', async () => {
    const { call, fake } = setup({ seed: [LESSON('001-a', 'x')] });
    assert.deepEqual((await call('memory_search', { query: '  ' })).results, []);
    assert.deepEqual(fake.calls(), []);
  });

  test('get returns the whole entry, quoted, capped at the entry limit', async () => {
    const long = `Sort the imports with biome before committing. ${'more '.repeat(600)}END`;
    const { call } = setup({ seed: [LESSON('001-a', long)] });
    const res = await call('memory_get', { id: 100 });
    assert.equal(res.id, 100);
    assert.equal(res.kind, 'lessons');
    assert.equal(res.job, '001-a');
    assert.ok(res.content.split('\n').every((l) => l.startsWith('> ')), 'every line quoted');
    assert.ok(res.content.length <= MAX_ENTRY_CHARS + 50);
    assert.equal(res.truncated, true);
    assert.match(res.summary, /quoted data/i);
    const short = (await setup({ seed: [LESSON('002-b', 'short one')] }).call('memory_get', { id: 100 }));
    assert.equal(short.truncated, false);
    assert.match(short.content, /short one/);
  });

  test('get never returns an entry of another project', async () => {
    const { fail, fake } = setup({ seed: [{ project: OTHER, title: 'Secret', content: 'Source: lessons of job 009-z\n- hidden', type: 'learning' }] });
    assert.match(await fail('memory_get', { id: 100 }), /no entry/i);
    assert.ok(fake.calls().every((c) => c.argv[0] !== 'save'));
  });

  test('get refuses an entry whose project line is not the one asked for', async () => {
    const { fail } = setup({ seed: [LESSON('001-a', 'x')], env: { FAKE_MCP_PROJECT: OTHER } });
    assert.match(await fail('memory_get', { id: 100 }), /no entry/i);
  });

  test('a missing id is a clear tool error, and the child stays up', async () => {
    const { call, fail, fake } = setup({ seed: [LESSON('001-a', 'x')] });
    assert.match(await fail('memory_get', { id: 999 }), /no entry/i);
    assert.equal((await call('memory_get', { id: 100 })).id, 100);
    assert.equal(spawns(fake).length, 1);
  });

  test('one engram mcp child serves every call', async () => {
    const { call, fake } = setup({ seed: [LESSON('001-a', 'one'), LESSON('002-b', 'two')] });
    await call('memory_get', { id: 100 });
    await call('memory_get', { id: 101 });
    await Promise.all([call('memory_get', { id: 100 }), call('memory_get', { id: 101 })]);
    const [only] = spawns(fake);
    assert.equal(spawns(fake).length, 1);
    assert.deepEqual(only.argv.slice(1), ['--tools=core', '--project', REPO]);
  });

  test('a child that died is restarted by the next call', async () => {
    const { call, fake } = setup({ seed: [LESSON('001-a', 'one')], env: { FAKE_MCP_DIE_AFTER: '1' } });
    assert.equal((await call('memory_get', { id: 100 })).id, 100);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await call('memory_get', { id: 100 })).id, 100);
    assert.equal(spawns(fake).length, 2);
  });

  test('a hung child times out with a tool error and is replaced', async () => {
    const { by, tools, fake, root } = setup({ seed: [LESSON('001-a', 'one')], env: { FAKE_MCP_HANG_CALL: '1' } });
    const quick = factoryTools({ root, home: fake.home, env: { HOME: fake.home, PATH: process.env.PATH, FAKE_MCP_LIVE: '1', FAKE_MCP_HANG_CALL: '1' }, memoryTimeoutMs: 4000 });
    sessions.push(() => quick.close());
    const get = quick.find((t) => t.name === 'memory_get');
    await assert.rejects(async () => get.run({ id: 100 }), /timed out/);
    await assert.rejects(async () => get.run({ id: 100 }), /timed out/);
    for (let i = 0; i < 50 && spawns(fake).length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(spawns(fake).length, 2, 'the hung child was killed and a new one started');
    assert.ok(by && tools);
  });

  test('close kills the child', async () => {
    const { call, tools, fake } = setup({ seed: [LESSON('001-a', 'one')] });
    await call('memory_get', { id: 100 });
    const { pid } = spawns(fake)[0];
    process.kill(pid, 0);
    tools.close();
    tools.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    await assert.rejects(async () => call('memory_get', { id: 100 }), /closed|stopped/i);
  });

  test('engram missing: a clear tool error', async () => {
    const { fail, fake } = setup({ seed: [] });
    const root = tempDir('mem-tools-nobin-');
    mkdirSync(join(root, 'factory'), { recursive: true });
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ repo: 'https://github.com/Acme/App', memory: { enabled: true } }));
    const empty = tempDir('mem-nohome-');
    const t = factoryTools({ root, home: empty, env: { HOME: empty, USERPROFILE: empty, PATH: process.env.PATH } });
    sessions.push(() => t.close());
    await assert.rejects(async () => t.find((x) => x.name === 'memory_search').run({ query: 'imports' }), /not installed/i);
    assert.ok(fail && fake);
  });

  test('a search result whose footer names another project is dropped', async () => {
    const garbage = 'Found 2 memories:\n\n[1] #5 (decision) \u2014 Mine\n    Source: lessons of job 001-a\n    - mine\n    2026-12-01 09:00:00 | project: repo:acme:app | scope: project\n\n[2] #6 (decision) \u2014 Foreign\n    Source: lessons of job 009-z\n    - foreign\n    2026-12-01 09:00:00 | project: repo:acme:other | scope: project\n\n';
    const { call } = setup({ seed: [LESSON('001-a', 'x')], env: { FAKE_GARBAGE: garbage } });
    const res = await call('memory_search', { query: 'mine foreign' });
    assert.deepEqual(res.results.map((r) => r.id), [5]);
  });

  test('the child is not asked anything before it answered initialize', async () => {
    const { call } = setup({ seed: [LESSON('001-a', 'one')], env: { FAKE_MCP_INIT_DELAY: '400' } });
    assert.equal((await call('memory_get', { id: 100 })).id, 100);
  });
});

describe('memory session: failures', { concurrency: true }, () => {
  const config = { repo: 'https://github.com/Acme/App', related_repos: [{ repo: 'acme/api', description: 'the api' }], memory: { enabled: true } };
  function session({ spawn, seed = [], env = {}, timeoutMs = 4000 } = {}) {
    const fake = installedEngram({ seed });
    const root = tempDir('mem-sess-');
    mkdirSync(join(root, 'factory'), { recursive: true });
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify(config));
    const s = createMemorySession({ root, home: fake.home, env: { HOME: fake.home, USERPROFILE: fake.home, PATH: process.env.PATH, FAKE_MCP_LIVE: '1', ...env }, ...(spawn ? { spawn } : {}), timeoutMs });
    sessions.push(() => s.close());
    return { s, fake };
  }

  test('a spawn that throws is a clear tool error, for the child and for the search', async () => {
    const { s } = session({ spawn: () => { throw new Error('EACCES: nope'); }, seed: [LESSON('001-a', 'x')] });
    await assert.rejects(s.get({ id: 100 }), /cannot start engram mcp: EACCES/);
    await assert.rejects(s.search({ query: 'imports' }), /cannot run engram: EACCES/);
  });

  test('a level whose child fails is recorded and the next level is still read', async () => {
    const seed = [{ project: 'product:acme:app', title: 'Lessons (job 003-c): Imports', content: 'Source: lessons of job 003-c\n- product wide', type: 'learning' }];
    // The repo child hangs on every call; the product child answers.
    const spawn = (path, args, options) => nodeSpawn(path, args, args.includes('repo:acme:app') ? { ...options, env: { ...options.env, FAKE_MCP_HANG_CALL: '1' } } : options);
    const { s } = session({ spawn, seed, timeoutMs: 1500 });
    const entry = await s.get({ id: 100 });
    assert.equal(entry.level, 'product');
    assert.match(entry.content, /product wide/);
  });

  test('when every level fails the error is the child failure, not "no entry"', async () => {
    const { s } = session({ seed: [LESSON('001-a', 'x')], env: { FAKE_MCP_HANG_CALL: '1' }, timeoutMs: 800 });
    await assert.rejects(s.get({ id: 100 }), /timed out/);
  });
});

describe('eminzo mcp process', () => {
  const MCP = fileURLToPath(new URL('../factory/lib/mcp.js', import.meta.url));
  for (const [signal, code] of [['SIGTERM', 143], ['SIGHUP', 129]]) {
    test(`${signal} closes the server: the engram child is killed and the exit code is ${code}`, async () => {
      const fake = installedEngram({ seed: [LESSON('001-a', 'one')] });
      const root = tempDir('mem-proc-');
      mkdirSync(join(root, 'factory'), { recursive: true });
      writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ repo: 'https://github.com/Acme/App', memory: { enabled: true } }));
      const server = nodeSpawn(process.execPath, [MCP], { env: { FACTORY_ROOT: root, HOME: fake.home, USERPROFILE: fake.home, PATH: process.env.PATH, FAKE_MCP_LIVE: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
      const exited = new Promise((resolve) => server.on('exit', (c, sig) => resolve({ c, sig })));
      let out = '';
      const answered = new Promise((resolve) => server.stdout.on('data', (d) => { out += d; if (out.includes('"id":2')) resolve(); }));
      const send = (m) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
      send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
      send({ id: 2, method: 'tools/call', params: { name: 'memory_get', arguments: { id: 100 } } });
      await answered;
      const { pid } = fake.calls().find((c) => c.argv[0] === 'mcp');
      process.kill(pid, 0);
      server.kill(signal);
      const end = await exited;
      assert.equal(end.c, code);
      await new Promise((r) => setTimeout(r, 300));
      assert.throws(() => process.kill(pid, 0), /ESRCH/);
    });
  }
});
