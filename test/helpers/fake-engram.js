// A fake managed Engram for tests: a temp home with ~/.eminzo/tools/engram/<version>/engram (script + install record + the
// `current.json` pointer `eminzo install` writes). The script keeps a tiny store in ENGRAM_DATA_DIR/fake-store.json (save upserts by
// project + topic, search filters by project and word, printing the format Engram 3.8.0 prints) and logs argv, env and cwd of every call.
// FAKE_MODE=fail|hang breaks it; FAKE_FAIL_ON=save|search|export breaks only that command, FAKE_HANG_ON=<command> hangs it, FAKE_EXPORT_OMIT=1 exports no row.
// An export logs the mode of its file and folder to export-modes.log. Like Engram, search cuts the text
// at 300 characters and ends it with `...`; export writes the full JSON of one project to the file it is given.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.js';

export const ENGRAM_VERSION = '3.8.0';
const FAKE = (log) => `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + '\\n');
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
  const words = positional.join(' ').toLowerCase().split(/\\s+/).filter(Boolean);
  const hits = store.filter((o) => o.project === flag('--project') && words.some((w) => (o.title + ' ' + o.content).toLowerCase().includes(w)));
  if (process.env.FAKE_GARBAGE) { process.stdout.write(process.env.FAKE_GARBAGE); process.exit(0); }
  const shown = hits.slice(0, Number(flag('--limit') || 10));
  if (!shown.length) { process.stdout.write('No memories found for: "' + positional.join(' ') + '"\\n'); process.exit(0); }
  process.stdout.write('Found ' + shown.length + ' memories:\\n\\n');
  shown.forEach((o, i) => process.stdout.write('[' + (i + 1) + '] #' + o.id + ' (' + o.type + ') \\u2014 ' + o.title + '\\n    ' + (o.content.length > 300 ? o.content.slice(0, 300) + '...' : o.content).split('\\n').join('\\n    ') + '\\n    ' + o.date + ' | project: ' + o.project + ' | scope: project\\n\\n'));
} else if (cmd === 'export') {
  const project = flag('--project');
  fs.appendFileSync(path.join(dir, 'export-modes.log'), (fs.statSync(positional[0]).mode & 0o777).toString(8) + ' ' + (fs.statSync(path.dirname(positional[0])).mode & 0o777).toString(8) + '\\n');
  const observations = process.env.FAKE_EXPORT_OMIT ? [] : store.filter((o) => !project || o.project === project).map((o) => ({ id: o.id, type: o.type, title: o.title, content: o.content, project: o.project, scope: 'project' }));
  fs.writeFileSync(positional[0], JSON.stringify({ version: '0.2.0', sessions: [], observations, prompts: [] }, null, 2));
  process.stdout.write('Exported to ' + positional[0] + '\\n');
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
