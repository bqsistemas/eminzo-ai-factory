// A fake managed Engram for tests: a temp home with ~/.eminzo/tools/engram/<version>/engram (script + install record + the
// `current.json` pointer `eminzo install` writes). The script keeps a tiny store in ENGRAM_DATA_DIR/fake-store.json (save upserts by
// project + topic, search filters by project and word, printing the format Engram 3.8.0 prints) and logs argv, env and cwd of every call.
// FAKE_UNKNOWN_PROJECT=1 makes `search` of a project with no entry fail like Engram 3.8.0 (`engram: unknown project: <p>`, exit 1).
// FAKE_SEARCH_ERR=<text> makes `search` print it ({project} is replaced) to stderr, or to stdout with FAKE_SEARCH_ERR_ON=stdout, and exit 1.
// FAKE_MODE=fail|hang breaks it; FAKE_FAIL_ON=save|search|mcp breaks only that command, FAKE_HANG_ON=<command> hangs it. `mcp` speaks the minimal MCP over stdio
// (initialize, tools/list, tools/call mem_get_observation) like `engram mcp --tools=core`; FAKE_MCP_MISSING=1 answers `not found`,
// FAKE_MCP_EARLY=1 exits after initialize, FAKE_MCP_PROJECT=<p> answers with another project line,
// FAKE_MCP_NOISE=<bytes> writes that much to stderr. FAKE_MCP_LIVE=1 makes `mcp` answer line by line while stdin stays open (a long-lived
// session), exiting at EOF; there FAKE_MCP_DIE_AFTER=<n> exits after n tool calls and FAKE_MCP_HANG_CALL=1 never answers a tool call, FAKE_MCP_INIT_DELAY=<ms> answers initialize late and
// refuses a tool call that arrives before that answer. Like Engram, search cuts the text
// at 300 characters and ends it with `...`.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.js';

export const ENGRAM_VERSION = '3.8.0';
const FAKE = (log) => `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + '\\n');
const [cmd, ...rest] = process.argv.slice(2);
const mode = process.env.FAKE_MODE;
if (process.env.FAKE_HANG_ON === cmd) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); process.exit(0); }
if (process.env.FAKE_FAIL_ON === cmd || mode === 'fail') { process.stderr.write('boom'); process.exit(3); }
if (mode === 'hang') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); process.exit(0); }
const dir = process.env.ENGRAM_DATA_DIR;
const storeFile = path.join(dir, 'fake-store.json');
const store = fs.existsSync(storeFile) ? JSON.parse(fs.readFileSync(storeFile, 'utf8')) : [];
const flag = (name) => { const i = rest.indexOf(name); return i < 0 ? undefined : rest[i + 1]; };
const positional = [];
for (let i = 0; i < rest.length; i++) { if (rest[i].startsWith('--')) i++; else positional.push(rest[i]); }
if (cmd === 'save') {
  const [title, content] = positional;
  const project = flag('--project');
  const topic = flag('--topic');
  const at = topic ? store.findIndex((o) => o.project === project && o.topic === topic) : -1;
  const row = { id: at >= 0 ? store[at].id : store.length + 1, project, topic, title, content, type: flag('--type') || 'manual', date: '2026-12-19 10:00:00' };
  if (at >= 0) store[at] = row; else store.push(row);
  fs.writeFileSync(storeFile, JSON.stringify(store));
  process.stdout.write('Memory saved: #' + row.id + ' "' + title + '" (' + row.type + ')\\n');
} else if (cmd === 'search') {
  if (process.env.FAKE_SEARCH_ERR) { (process.env.FAKE_SEARCH_ERR_ON === 'stdout' ? process.stdout : process.stderr).write(process.env.FAKE_SEARCH_ERR.split('{project}').join(flag('--project')) + '\\n'); process.exit(1); }
  if (process.env.FAKE_UNKNOWN_PROJECT && !store.some((o) => o.project === flag('--project'))) { process.stderr.write('engram: unknown project: ' + flag('--project') + '\\n'); process.exit(1); }
  const words = positional.join(' ').toLowerCase().split(/\\s+/).filter(Boolean);
  const hits = store.filter((o) => o.project === flag('--project') && words.some((w) => (o.title + ' ' + o.content).toLowerCase().includes(w)));
  if (process.env.FAKE_GARBAGE) { process.stdout.write(process.env.FAKE_GARBAGE); process.exit(0); }
  const shown = hits.slice(0, Number(flag('--limit') || 10));
  if (!shown.length) { process.stdout.write('No memories found for: "' + positional.join(' ') + '"\\n'); process.exit(0); }
  process.stdout.write('Found ' + shown.length + ' memories:\\n\\n');
  shown.forEach((o, i) => process.stdout.write('[' + (i + 1) + '] #' + o.id + ' (' + o.type + ') \\u2014 ' + o.title + '\\n    ' + (o.content.length > 300 ? o.content.slice(0, 300) + '...' : o.content).split('\\n').join('\\n    ') + '\\n    ' + o.date + ' | project: ' + o.project + ' | scope: project\\n\\n'));
} else if (cmd === 'mcp' && process.env.FAKE_MCP_LIVE) {
  const project = flag('--project');
  let calls = 0;
  let ready = false;
  const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    const m = JSON.parse(line);
    if (m.method === 'initialize') {
      const answer = () => { ready = true; reply(m.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'engram', version: '3.8.0' } }); };
      if (process.env.FAKE_MCP_INIT_DELAY) setTimeout(answer, Number(process.env.FAKE_MCP_INIT_DELAY)); else answer();
    } else if (m.method === 'tools/call' && m.params.name === 'mem_get_observation') {
      if (!ready) { reply(m.id, { content: [{ type: 'text', text: 'not initialized' }], isError: true }); return; }
      calls += 1;
      if (process.env.FAKE_MCP_HANG_CALL) return;
      const o = store.find((x) => x.id === m.params.arguments.id);
      if (!o) reply(m.id, { content: [{ type: 'text', text: 'Observation not found' }], isError: true });
      else reply(m.id, { content: [{ type: 'text', text: JSON.stringify({ project, result: '#' + o.id + ' [' + o.type + '] ' + o.title + '\\n' + o.content + '\\nSession: s\\nProject: ' + (process.env.FAKE_MCP_PROJECT || o.project) + '\\nScope: project\\nCreated: ' + o.date }) }] });
      if (process.env.FAKE_MCP_DIE_AFTER && calls >= Number(process.env.FAKE_MCP_DIE_AFTER)) setTimeout(() => process.exit(0), 20);
    }
  }).on('close', () => process.exit(0));
} else if (cmd === 'mcp') {
  const input = fs.readFileSync(0, 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l));
  const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
  const project = flag('--project');
  if (process.env.FAKE_MCP_NOISE) process.stderr.write('x'.repeat(Number(process.env.FAKE_MCP_NOISE)));
  for (const m of input) {
    if (m.method === 'initialize') {
      reply(m.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'engram', version: '3.8.0' } });
      if (process.env.FAKE_MCP_EARLY) process.exit(0);
    } else if (m.method === 'tools/list') {
      reply(m.id, { tools: [{ name: 'mem_get_observation' }] });
    } else if (m.method === 'tools/call' && m.params.name === 'mem_get_observation') {
      const o = store.find((x) => x.id === m.params.arguments.id);
      if (!o || process.env.FAKE_MCP_MISSING) { reply(m.id, { content: [{ type: 'text', text: 'Observation #' + m.params.arguments.id + ' not found' }], isError: true }); continue; }
      const text = '#' + o.id + ' [' + o.type + '] ' + o.title + '\\n' + o.content + '\\nSession: manual-save-' + o.project + '\\nProject: ' + (process.env.FAKE_MCP_PROJECT || o.project) + '\\nScope: project\\nDuplicates: 1\\nRevisions: 1\\nCreated: ' + o.date;
      reply(m.id, { content: [{ type: 'text', text: JSON.stringify({ project, project_path: '', project_source: 'process_override', result: text }) }] });
    }
  }
}
`;

/** A temp home with a managed engram and its call log; \`seed\` rows go straight into the store. */
export function installedEngram({ record = true, sha, pointer = true, version = ENGRAM_VERSION, seed = [] } = {}) {
  const home = tempDir('mem-home-');
  const log = join(home, 'calls.log');
  const parent = join(home, '.eminzo/tools/engram');
  const dir = join(parent, version);
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'engram');
  writeFileSync(bin, FAKE(log));
  chmodSync(bin, 0o755);
  if (record) {
    const entrySha256 = sha ?? createHash('sha256').update(readFileSync(bin)).digest('hex');
    writeFileSync(join(dir, '.eminzo-tool.json'), JSON.stringify({ name: 'engram', version, entrySha256 }));
  }
  if (pointer) writeFileSync(join(parent, 'current.json'), JSON.stringify({ version }));
  const data = join(home, '.eminzo/memory');
  mkdirSync(data, { recursive: true });
  const storeFile = join(data, 'fake-store.json');
  if (seed.length) writeFileSync(storeFile, JSON.stringify(seed.map((o, i) => ({ id: i + 100, type: 'decision', date: '2026-12-01 09:00:00', topic: null, ...o }))));
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const store = () => (existsSync(storeFile) ? JSON.parse(readFileSync(storeFile, 'utf8')) : []);
  return { home, bin, data, calls, store };
}
