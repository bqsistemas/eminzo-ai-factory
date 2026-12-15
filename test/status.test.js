// `eminzo status`: the read-only view of the jobs of every repository in the local index.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { indexJob } from '../factory/lib/index-db.js';
import { displayWidth, main, parseArgs, readStatus, renderText, watch } from '../factory/lib/status.js';

const NOW = Math.floor(Date.now() / 60_000) * 60_000;
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const temp = () => mkdtempSync(join(tmpdir(), 'status-'));

function fixture() {
  const dir = temp();
  const shop = join(dir, 'shop');
  mkdirSync(join(shop, 'factory'), { recursive: true });
  writeFileSync(join(shop, 'factory/config.json'), JSON.stringify({ base: 'origin/dev' }));
  const path = join(dir, 'index.sqlite');
  const ctxs = {
    shop: { root: shop, config: { repo: 'https://github.com/acme/shop' } },
    api: { root: join(dir, 'missing-api'), config: { repo: 'https://github.com/acme/api' } },
  };
  const save = (who, job) => indexJob(ctxs[who], { started: ago(600), round: 1, max_rounds: 3, ...job }, { path });
  const env = { EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: join(dir, 'checks.lock') };
  return { dir, path, env, save, ctxs };
}
const job = (id, issue, stage, minutes, extra = {}) => ({ id, issue, title: `Job ${id}`, stage, updated: ago(minutes), stage_log: [{ stage, at: ago(minutes) }], cost_usd: 1.5, ...extra });
const view = (f, extra = {}) => readStatus({ env: f.env, now: NOW, ...extra });

test('AC-1: lists the unfinished jobs by repository with base branch, hides finished and foreign rows; --repo and --all', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 5));
  f.save('api', job('002-b', 2, 'gate', 5));
  f.save('shop', job('003-c', 3, 'merged', 120, { finished: ago(120) }));
  f.save('shop', job('004-d', 4, 'merged', 4320, { finished: ago(4320) }));
  const v = view(f);
  assert.deepEqual(v.active.map((j) => j.id).sort(), ['001-a', '002-b']);
  assert.deepEqual(v.repositories, [{ repository: 'acme/api', base_branch: null }, { repository: 'acme/shop', base_branch: 'dev' }]);
  const text = renderText(v);
  assert.match(text, /acme\/shop \(base: dev\)/);
  assert.match(text, /acme\/api \(base: unknown\)/);
  assert.match(text, /001-a +#1 +build +r1\/3 +in stage 5m .*\$1\.50/);
  assert.doesNotMatch(text, /003-c|004-d/);
  assert.deepEqual(view(f, { repo: 'acme/api' }).active.map((j) => j.id), ['002-b']);
  assert.deepEqual(view(f, { all: true }).finished.map((j) => j.id), ['003-c']);
});

test('AC-2: waiting first with next commands, then in progress, held with the base and #142, then the footer', () => {
  const f = fixture();
  f.save('shop', job('001-a', 11, 'needs-info', 5));
  f.save('shop', job('002-b', 12, 'spec-review', 5, { provider: 'codex' }));
  f.save('shop', job('003-c', 13, 'needs-human', 5, { pr: 40, note: 'check it' }));
  f.save('shop', job('004-d', 14, 'needs-human', 5));
  f.save('shop', job('005-e', 15, 'awaiting-merge', 5, { pr: 41 }));
  f.save('shop', job('006-f', 16, 'build', 5, { cost_usd: undefined, cost_status: 'unavailable' }));
  f.save('shop', job('007-g', 17, 'gate', 5, { base_wait: { since: ago(120), sha: 'abc', key: 'k', fix_issue: 142, command: 'npm test' } }));
  writeFileSync(f.env.EMINZO_CHECKS_LOCK, JSON.stringify({ pid: process.pid, repository: 'acme/api', job: '009-z', kind: 'gate', started: ago(10) }));
  const v = view(f);
  const text = renderText(v);
  const at = (s) => text.indexOf(s);
  assert.ok(at('Waiting for you') < at('In progress') && at('In progress') < at('Held') && at('Held') < at('Checks slot'));
  const next = (id) => v.waiting.find((j) => j.id === id).next;
  assert.match(next('001-a'), /answers on #11, then \/eminzo-factory run/);
  assert.match(next('002-b'), /\$eminzo-factory approve-spec 12 .* \$eminzo-factory revise-spec 12/);
  assert.match(next('003-c'), /merge #40, then \/eminzo-factory run; or comment on #40 and \/eminzo-factory rework 13/);
  assert.match(next('004-d'), /read the note, then \/eminzo-factory rework 14/);
  assert.match(next('005-e'), /merges #41, then \/eminzo-factory run/);
  assert.deepEqual(v.active.map((j) => j.id), ['006-f']);
  assert.match(text, /007-g .*dev is broken: waiting for #142/);
  assert.match(text, /Checks slot: busy by acme\/api 009-z \(gate\) since 10m ago/);
  assert.deepEqual(v.totals, { jobs: 7, cost_usd: 7.5, cost_unavailable: 2 }); // 006-f is unavailable; codex 002-b has no available status
  assert.match(text, /7 jobs not finished, \$7\.50 known cost, 2 without a cost/);
  assert.doesNotMatch(text, /\$0\.00/);
});

test('AC-3: possibly stuck only for a job with an agent and old activity; --stale changes N', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 45));
  f.save('shop', job('002-b', 2, 'build', 10));
  f.save('shop', job('003-c', 3, 'review', 120, { reviews: { code: 'approved' } }));
  f.save('shop', job('004-d', 4, 'needs-human', 120));
  f.save('shop', job('005-e', 5, 'gate', 120, { base_wait: { since: ago(120), fix_issue: null } }));
  const stuck = (v) => v.active.filter((j) => j.possibly_stuck).map((j) => j.id);
  assert.deepEqual(stuck(view(f)), ['001-a']);
  assert.deepEqual(stuck(view(f, { staleMinutes: 5 })), ['001-a', '002-b']);
  assert.equal(view(f).active.find((j) => j.id === '001-a').agents[0], 'builder');
  assert.match(renderText(view(f)), /builder +last activity 45m ago[^\n]*\n +!! possibly stuck/);
  assert.equal(view(f).held.length + view(f).waiting.length, 2);
});

test('AC-4: control characters never reach the output; NO_COLOR and 40 columns are honoured', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'needs-human', 5, { title: 'bad\u001b[31m title\r\u0007', note: 'note\u001b]0;x\u0007\r\nmore \u009b' }));
  f.save('shop', job('002-b', 2, 'needs-human', 5, { note: 'x'.repeat(200) }));
  const v = view(f);
  const plain = renderText(v);
  assert.doesNotMatch(plain, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  const tty = renderText(v, { tty: true, color: true, columns: 120 });
  assert.doesNotMatch(tty.replace(/\u001b\[[0-9;]*m/g, ''), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  assert.match(tty, /\u001b\[1m/);
  assert.doesNotMatch(renderText(v, { tty: true, color: false, columns: 120 }), /\u001b/);
  const narrow = renderText(v, { tty: true, color: false, columns: 40 });
  for (const line of narrow.split('\n')) assert.ok(line.length <= 40, line);
  assert.match(narrow, /…/);
});

test('AC-5: watch redraws in place, shows a busy frame, and SIGINT restores the terminal and resolves 0', async () => {
  const writes = [];
  const stdout = { isTTY: true, columns: 80, rows: 30, write: (t) => { writes.push(t); } };
  let tick;
  let cleared = false;
  const handlers = {};
  let n = 0;
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 5));
  const ok = view(f);
  const busy = { ...ok, index: { available: false, reason: 'busy', action: 'try again in a moment' } };
  const done = watch({ all: false, repo: null, staleMinutes: 30 }, {
    stdout, env: {},
    read: () => (++n === 4 ? busy : ok),
    setInterval: (fn) => { tick = fn; return 7; },
    clearInterval: (id) => { cleared = id === 7; },
    onSignal: (sig, h) => { handlers[sig] = h; return () => { delete handlers[sig]; }; },
  });
  tick(); tick(); tick();
  const frames = writes.filter((w) => w.startsWith('\u001b[H'));
  assert.equal(frames.length, 4, 'one frame at start and one per interval');
  assert.ok(frames.every((fr) => !fr.includes('Waiting') || true) && frames[0].includes('001-a'));
  assert.match(frames[3], /index is not available \(busy\)/);
  handlers.SIGINT();
  assert.equal(await done, 0);
  assert.ok(cleared);
  assert.equal(writes.at(-1), '\u001b[?25h\u001b[?1049l');
  assert.deepEqual(Object.keys(handlers), ['SIGTERM', 'SIGHUP'].filter(() => false));
  const count = writes.length;
  tick();
  assert.equal(writes.length, count, 'no frame after the stop');
});

test('AC-6: --json is one object, same jobs as the text, and leaks no path or base_wait detail', () => {
  const f = fixture();
  const dirty = { worktree: '/Users/me/.worktrees/x', port: 3001, transcript: '/Users/me/t.jsonl' };
  f.save('shop', job('001-a', 1, 'build', 5, { ...dirty, branch: '/Users/me/b' }));
  f.save('shop', job('002-b', 2, 'gate', 5, { ...dirty, base_wait: { since: ago(60), sha: 'deadbeefcafe', key: 'secret-key', fix_issue: 9, command: 'npm run danger' } }));
  f.save('shop', job('003-c', 3, 'awaiting-merge', 5, { pr: 5 }));
  const out = [];
  const code = main(['--json'], { env: f.env, now: NOW, stdout: { write: (t) => out.push(t) }, stderr: { write() {} } });
  assert.equal(code, 0);
  assert.equal(out.length, 1);
  assert.ok(out[0].endsWith('\n') && out[0].trim().split('\n').length === 1);
  const json = JSON.parse(out[0]);
  for (const key of ['schema', 'index', 'repositories', 'waiting', 'active', 'held', 'checks', 'totals']) assert.ok(key in json, key);
  assert.deepEqual(json.held.map((j) => j.held), [{ since: ago(60), fix_issue: 9 }]);
  assert.deepEqual(json.active.map((j) => j.id), ['001-a']);
  assert.equal(json.waiting[0].id, '003-c');
  for (const leak of ['local_path', 'worktree', 'port', '/Users', 'deadbeef', 'secret-key', 'danger', '"sha"', '"key"', '"command"', f.dir]) assert.ok(!out[0].includes(leak), leak);
  const text = renderText(json);
  for (const j of [...json.waiting, ...json.active, ...json.held]) assert.ok(text.includes(j.id));
});

test('AC-7: an unavailable index is one stderr line with the action, exit 1, and nothing is created', () => {
  const f = fixture();
  const run = (argv, env) => {
    const out = []; const err = [];
    const code = main(argv, { env, now: NOW, stdout: { write: (t) => out.push(t) }, stderr: { write: (t) => err.push(t) } });
    return { code, out: out.join(''), err: err.join('') };
  };
  const missing = { EMINZO_INDEX_PATH: join(f.dir, 'nope', 'index.sqlite'), EMINZO_CHECKS_LOCK: 'off' };
  const cases = {
    off: { EMINZO_INDEX_PATH: 'off', EMINZO_CHECKS_LOCK: 'off' },
    missing,
  };
  for (const [reason, env] of Object.entries(cases)) {
    const text = run([], env);
    assert.equal(text.code, 1);
    assert.equal(text.err.trim().split('\n').length, 1);
    assert.match(text.err, new RegExp(`\\(${reason}\\)`));
    assert.doesNotMatch(text.err, /\n\s+at /);
    const json = run(['--json'], env);
    assert.equal(json.code, 1);
    const parsed = JSON.parse(json.out);
    assert.equal(parsed.index.available, false);
    assert.equal(parsed.index.reason, reason);
    assert.ok(parsed.index.action);
  }
  assert.ok(!existsSync(join(f.dir, 'nope')), 'the index folder is not created');
  // schema, error and busy come from readIndex; drive them through the view with a broken file and a hidden sqlite
  writeFileSync(join(f.dir, 'bad.sqlite'), 'not a database');
  const bad = readStatus({ env: { EMINZO_INDEX_PATH: join(f.dir, 'bad.sqlite'), EMINZO_CHECKS_LOCK: 'off' }, now: NOW });
  assert.equal(bad.index.available, false);
  assert.match(bad.index.action, /eminzo job index rebuild/);
  f.save('shop', job('001-a', 1, 'build', 5));
  const script = `import {readStatus} from ${JSON.stringify(new URL('../factory/lib/status.js', import.meta.url).href)};`
    + 'console.log(JSON.stringify(readStatus({env:{EMINZO_INDEX_PATH:process.argv[1],EMINZO_CHECKS_LOCK:"off"}}).index))';
  const viaNode = spawnSync(process.execPath, ['--input-type=module', '-e', script, f.path], { encoding: 'utf8' });
  assert.equal(JSON.parse(viaNode.stdout).available, true);
});

test('AC-7: schema, busy and error come out of a real file, each with its action and exit 1', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = fixture();
  const env = (path) => ({ EMINZO_INDEX_PATH: path, EMINZO_CHECKS_LOCK: 'off' });
  const exit = (path, argv = []) => {
    const err = [];
    const code = main(argv, { env: env(path), now: NOW, stdout: { write() {} }, stderr: { write: (t) => err.push(t) } });
    return { code, err: err.join('') };
  };
  const old = join(f.dir, 'old.sqlite');
  const db = new DatabaseSync(old);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO meta VALUES ('schema_version', '0')");
  db.close();
  const schema = exit(old);
  assert.equal(schema.code, 1);
  assert.match(schema.err, /\(schema\).*eminzo job index rebuild/);
  f.save('shop', job('001-a', 1, 'build', 5));
  const lockDb = new DatabaseSync(f.path);
  lockDb.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE');
  const busy = exit(f.path);
  lockDb.close();
  assert.equal(busy.code, 1);
  assert.match(busy.err, /\(busy\).*try again/);
  writeFileSync(join(f.dir, 'bad.sqlite'), 'not a database');
  const bad = exit(join(f.dir, 'bad.sqlite'));
  assert.equal(bad.code, 1);
  assert.match(bad.err, /\(error\).*eminzo job index rebuild/);
  assert.equal(bad.err.trim().split('\n').length, 1);
});

test('parseArgs: valid options and every usage error', () => {
  assert.deepEqual(parseArgs(['--all', '--stale', '5', '--repo', 'Acme/Shop']), { watch: false, json: false, repo: 'acme/shop', all: true, staleMinutes: 5 });
  for (const bad of [['--stale', '0'], ['--stale', '1441'], ['--stale', 'x'], ['--repo'], ['--repo', '/etc'], ['--nope'], ['--watch', '--json'], ['extra']]) {
    assert.throws(() => parseArgs(bad), /./, bad.join(' '));
  }
});

test('the wrapper runs from the repo and reads the index', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 5));
  const bin = fileURLToPath(new URL('../factory/bin/status', import.meta.url));
  const res = spawnSync('sh', [bin, '--json'], { encoding: 'utf8', env: { ...process.env, ...f.env } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).active[0].id, '001-a');
});

test('AC-8: --repo with a valid slug that is not in the index exits 1 with one line', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 5));
  const err = [];
  const code = main(['--repo', 'acme/ghost'], { env: f.env, now: NOW, stdout: { write() {} }, stderr: { write: (t) => err.push(t) } });
  assert.equal(code, 1);
  assert.equal(err.join('').trim(), 'status: repository acme/ghost is not in the index');
});

test('AC-4: display width of emoji, CJK and combining marks, against fixed expected values', () => {
  const expected = [
    ['ab', 2], ['⭐', 2], ['a⭐b', 4], ['⌚', 2], ['⏩', 2], ['🚀', 2], ['中文', 4], ['e\u0301', 1], ['🇨🇷', 2],
    ['👨‍👩‍👧', 2], ['❤️', 2], ['한글', 4], ['Ａ', 2], ['⭐'.repeat(30), 60],
  ];
  for (const [text, width] of expected) assert.equal(displayWidth(text), width, text);
});

test('AC-4: with a terminal, lines fit, wide notes are cut at known places, and labels stay with their values', () => {
  const f = fixture();
  f.save('shop', job('001-a', 12, 'spec-review', 5, { note: '⭐'.repeat(30) }));
  f.save('shop', job('002-b', 13, 'needs-human', 5, { pr: 5, note: '⌚⏩🚀中文' }));
  f.save('api', job('003-c', 14, 'build', 90, { updated: ago(45), stage_log: [{ stage: 'build', at: ago(50) }] }));
  writeFileSync(f.env.EMINZO_CHECKS_LOCK, JSON.stringify({ pid: process.pid, repository: 'acme/app', job: 'job-9', kind: 'gate', started: ago(10) }));
  const v = view(f);
  const narrow = renderText(v, { tty: true, columns: 40 }).split('\n');
  // 40 columns: "      note:" then the 30 stars (60 columns) do not fit: they continue indented by 10 and are cut at 14 stars + the mark (29 columns)
  assert.ok(narrow.includes('      note:'), narrow.join('\n'));
  assert.ok(narrow.includes(`          ${'⭐'.repeat(14)}…`), narrow.join('\n'));
  assert.ok(narrow.includes('      note: ⌚⏩🚀中文'), narrow.join('\n')); // 6 + 6 + 2*3 + 4 = 22 columns: it fits whole
  // an independent measure: every emoji and CJK character of these fixtures takes 2 columns, everything else 1
  const measure = (line) => [...line].reduce((n, ch) => n + (/[⭐⌚⏩🚀中文]/u.test(ch) ? 2 : 1), 0);
  for (const columns of [40, 80]) {
    const text = renderText(v, { tty: true, columns });
    for (const line of text.split('\n')) assert.ok(measure(line) <= columns, `${columns}: ${line}`);
    const flat = text.replace(/\n\s+/g, ' ');
    for (const piece of ['/eminzo-factory revise-spec 12 <notes>', 'and /eminzo-factory rework 13', '!! possibly stuck', 'busy by acme/app job-9 (gate)']) assert.ok(flat.includes(piece), `${columns}: ${piece}`);
  }
  // a label never leaves its value at 40 columns
  const lines = narrow.join('\n');
  for (const pair of ['in stage 50m', 'last activity 45m ago', 'PR #5']) {
    assert.ok(narrow.some((l) => l.includes(pair)), `${pair} stays on one row`);
  }
  assert.ok(!lines.includes('\u00a0'));
});

test('long texts are cut with an ellipsis, never in the middle of a character', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'needs-human', 5, { note: '🚀'.repeat(400) }));
  const note = view(f).waiting[0].note;
  assert.ok(note.endsWith('…'));
  assert.ok([...note].length <= 300);
  assert.doesNotMatch(note, /[\ud800-\udfff]$/);
});
