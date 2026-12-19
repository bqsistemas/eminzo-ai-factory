// `eminzo status` with the identity of the installer and `eminzo doctor`: header, titled boxes, glyphs, a closing line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { COLORS, STATUS } from '../cli/src/tui/theme.js';
import { COLORS as FACTORY_COLORS, STATUS as FACTORY_STATUS } from '../factory/lib/status-render.js';
import { displayWidth, main, readStatus, renderText, watch } from '../factory/lib/status.js';
import { NOW, ago, fixture, full, job } from './helpers/status-fixture.js';

const GOLDEN = JSON.parse(readFileSync(fileURLToPath(new URL('./helpers/status-json-golden.json', import.meta.url)), 'utf8'));
const view = (f, extra = {}) => readStatus({ env: f.env, now: NOW, ...extra });
const strip = (text) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
const run = (f, argv, io = {}) => {
  const out = []; const err = [];
  const stdout = { write: (t) => out.push(t), ...(io.stdout ?? {}) };
  const code = main(argv, { env: f.env, now: NOW, stdout, stderr: { write: (t) => err.push(t) }, ...io, ...(io.stdout ? { stdout } : {}) });
  return { code, out: out.join(''), err: err.join('') };
};
const opts = (f, extra = {}) => ({ version: '0.5.0', home: f.dir, indexFile: f.path, ...extra });

test('the factory palette is the installer palette (the engine cannot import from cli/)', () => {
  assert.deepEqual(FACTORY_COLORS, COLORS);
  assert.deepEqual(FACTORY_STATUS, STATUS, 'warn and bad too');
});

test('header with the version, a rule, titled boxes and a closing summary, at 80 and 120 columns', () => {
  const f = full();
  const v = view(f);
  for (const columns of [80, 120]) {
    const text = renderText(v, { tty: true, columns, ...opts(f) });
    const lines = text.replace(/\n$/, '').split('\n');
    const width = Math.min(columns, 100);
    for (const line of lines) assert.ok(displayWidth(line) <= columns, `${columns}: ${line}`);
    assert.match(lines[0], /^eminzo \/ status\s+v0\.5\.0$/);
    assert.equal(displayWidth(lines[0]), width);
    assert.equal(lines[1], '─'.repeat(width));
    for (const title of ['Waiting on you', 'Running', 'Held by a broken base', 'Checks']) assert.match(text, new RegExp(`┌─ ${title}`));
    assert.ok(text.indexOf('Waiting on you') < text.indexOf('Running') && text.indexOf('Running') < text.indexOf('Held by') && text.indexOf('Held by') < text.indexOf('┌─ Checks'));
    assert.match(lines.at(-1), /^2 waiting · 2 running · 1 held · checks free/);
    assert.match(text, /acme\/shop/);
    assert.match(text, /001-login/);
    assert.match(text, /#11/);
    assert.match(text, /Add login throttling/);
  }
});

test('context line: index shortened to ~, the repo filter and the read time', () => {
  const f = full();
  const text = renderText(view(f, { repo: 'acme/api' }), { ...opts(f), columns: 100, repo: 'acme/api' });
  assert.match(text, /~\/index\.sqlite/);
  assert.match(text, /repo acme\/api/);
  assert.match(text, /read \d\d:\d\d:\d\d/);
  assert.doesNotMatch(text, new RegExp(f.dir));
});

test('the next command is shown whole, in the brand color, under the waiting job', () => {
  const f = full();
  const plain = renderText(view(f), { ...opts(f), columns: 120 });
  assert.match(plain, /→ merge #40, then \/eminzo-factory run; or comment on #40 and \/eminzo-factory rework 11/);
  const colored = renderText(view(f), { ...opts(f), columns: 120, color: true, truecolor: true });
  assert.ok(colored.includes('\u001b[38;2;57;255;20m→ merge #40'), 'brand #39FF14');
  const narrow = renderText(view(f), { ...opts(f), columns: 60 });
  assert.match(narrow.replace(/│\s*\n│\s*/g, ' ').replace(/ +/g, ' '), /\/eminzo-factory approve-spec 12 or \/eminzo-factory revise-spec 12 <notes>/);
});

test('age is colored by staleness against --stale', () => {
  const f = full();
  const colored = (staleMinutes) => renderText(view(f, { staleMinutes }), { ...opts(f), columns: 120, color: true, truecolor: true });
  const WARN = '\u001b[38;2;210;153;34m';
  const BAD = '\u001b[38;2;248;81;73m';
  const row = (text, id) => text.split('\n').filter((l) => l.includes('·') && (l.includes('needs-human') || l.includes('spec-review'))).find((l) => l.includes(id === '001' ? 'needs-human' : 'spec-review'));
  assert.ok(row(colored(30), '001').includes(WARN), 'a 95m wait is over 30m');
  assert.ok(!row(colored(30), '002').includes(WARN) && !row(colored(30), '002').includes(BAD), '8m is fresh');
  assert.ok(row(colored(10), '001').includes(BAD), 'over four times the limit');
  assert.ok(row(colored(5), '002').includes(WARN));
});

test('the stuck job is marked with a warning glyph and says how long', () => {
  const f = full();
  const text = renderText(view(f), { ...opts(f), columns: 100 });
  assert.match(text, /! possibly stuck: no activity for 50m/);
  assert.doesNotMatch(renderText(view(f, { staleMinutes: 90 }), { ...opts(f), columns: 100 }), /possibly stuck/);
});

test('held jobs name the base and the fix issue; a lock older than the fixed clock reads as stale and shows its holder', () => {
  const f = full();
  writeFileSync(f.env.EMINZO_CHECKS_LOCK, JSON.stringify({ pid: process.pid, repository: 'acme/app', job: 'job-9', kind: 'gate', started: ago(10) }));
  const text = renderText(view(f), { ...opts(f), columns: 100 });
  assert.match(text, /005-docs/);
  assert.match(text, /the base branch is broken: waiting for #142/);
  assert.match(text, /stale by acme\/app job-9 \(gate\) since 10m ago/);
  assert.match(text, /checks stale\s*$/m);
});

test('an empty section collapses to one muted line; a view with nothing says so', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'needs-human', 5, { title: 'Only this' }));
  const text = renderText(view(f), { ...opts(f), columns: 80 });
  assert.match(text, /^· Running\s+none$/m);
  assert.match(text, /^· Held by a broken base\s+none$/m);
  assert.doesNotMatch(text, /┌─ Running/);
  assert.match(text, /┌─ Waiting on you/);
  assert.doesNotMatch(text, /Nothing waiting/);

  const idle = fixture();
  idle.save('shop', job('009-z', 9, 'merged', 120, { finished: ago(120) }));
  for (const columns of [80, 120]) {
    const quiet = renderText(view(idle), { ...opts(idle), columns });
    assert.match(quiet, /Nothing waiting\. All quiet\./);
    assert.match(quiet, /0 waiting · 0 running · 0 held · checks free/);
    assert.doesNotMatch(quiet, /┌─ Waiting on you|┌─ Running/);
    for (const line of quiet.split('\n')) assert.ok(displayWidth(line) <= columns);
  }
});

test('--all adds a Recently finished box that is absent without it', () => {
  const f = full();
  assert.doesNotMatch(renderText(view(f), { ...opts(f) }), /Recently finished|006-old/);
  const all = renderText(view(f, { all: true }), { ...opts(f), all: true });
  assert.match(all, /┌─ Recently finished/);
  assert.match(all, /006-old/);
  assert.match(all, /finished: last 24h/);
});

test('long titles and repository names are cut with an ellipsis and never overflow, even at 40 columns', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'build', 5, { title: 'T'.repeat(200) }));
  f.save('shop', job('002-b', 2, 'needs-human', 5, { title: '中文'.repeat(60), note: 'n'.repeat(250) }));
  for (const columns of [40, 80, 120]) {
    const text = renderText(view(f), { ...opts(f), columns, tty: true });
    for (const line of text.split('\n')) assert.ok(displayWidth(line) <= columns, `${columns}: ${line}`);
    assert.match(text, /T…/);
    assert.match(text, /…/);
  }
  const narrow = renderText(view(f), { ...opts(f), columns: 60 });
  assert.match(narrow, /\bshop\b/);
});

test('external text is sanitized: escape sequences in a title, a note or a repo never reach the output', () => {
  const f = fixture();
  f.save('shop', job('001-a', 1, 'needs-human', 5, { title: 'bad\u001b[31m title\u001b]0;pwned\u0007\r', note: 'note\u009b\u001b[2J' }));
  const raw = view(f);
  const text = renderText(raw, { ...opts(f), color: true, columns: 100 });
  assert.doesNotMatch(strip(text), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  // a view that was not cleaned by readStatus is cleaned by the renderer
  const dirty = structuredClone(raw);
  dirty.waiting[0].title = 'x\u001b[31mred\u001b[0m\u0007';
  dirty.waiting[0].repository = 'evil\u001b[2Jrepo';
  dirty.waiting[0].next = 'run\u001b[31m this';
  const out = renderText(dirty, { ...opts(f), columns: 100 });
  assert.doesNotMatch(out, /\u001b|\u0007|\u009b/);
  assert.match(out, /x red|x\s*\[31mred|xred/);
});

test('NO_COLOR and a pipe produce no escape sequences; a terminal with color does', () => {
  const f = full();
  const piped = run(f, [], { env: { ...f.env, COLUMNS: '70' } });
  assert.equal(piped.code, 0);
  assert.doesNotMatch(piped.out, /\u001b/);
  for (const line of piped.out.split('\n')) assert.ok(displayWidth(line) <= 70, line);
  const noColor = run(f, [], { env: { ...f.env, NO_COLOR: '1' }, stdout: { isTTY: true, columns: 90 } });
  assert.doesNotMatch(noColor.out, /\u001b/);
  const colored = run(f, [], { env: { ...f.env, COLORTERM: 'truecolor' }, stdout: { isTTY: true, columns: 90 } });
  assert.match(colored.out, /\u001b\[38;2;57;255;20m/);
  assert.match(colored.out, /\u001b\[38;2;48;59;69m/, 'border #303B45');
  assert.match(colored.out, /\u001b\[38;2;139;148;158m/, 'secondary #8B949E');
  for (const line of strip(colored.out).split('\n')) assert.ok(displayWidth(line) <= 90, line);
  const dflt = run(f, [], { env: { ...f.env } });
  assert.ok(dflt.out.split('\n').every((l) => displayWidth(l) <= 100));
  assert.ok(dflt.out.split('\n').some((l) => displayWidth(l) > 80), 'a pipe without COLUMNS uses 100');
});

test('--json is byte-for-byte what it was before the redesign', () => {
  const f = full();
  assert.equal(run(f, ['--json']).out, GOLDEN.plain);
  assert.equal(run(f, ['--json', '--all']).out, GOLDEN.all);
  assert.equal(run(f, ['--json', '--repo', 'acme/api']).out, GOLDEN.repo);
  assert.equal(run(f, ['--json', '--stale', '5']).out, GOLDEN.stale);
});

test('--repo, --all and --stale still filter the text view', () => {
  const f = full();
  const api = run(f, ['--repo', 'acme/api']);
  assert.match(api.out, /004-rate/);
  assert.doesNotMatch(api.out, /001-login|003-search/);
  assert.match(api.out, /repo acme\/api/);
  assert.match(run(f, ['--all']).out, /006-old/);
  assert.match(run(f, ['--stale', '5']).out, /possibly stuck/);
  assert.equal(run(f, ['--repo', 'acme/ghost']).code, 1);
  assert.match(run(f, ['--repo', 'acme/ghost']).err, /not in the index/);
});

test('an unavailable index is a warning box in the view and one stderr line from the command', () => {
  const f = fixture();
  const v = view(f);
  assert.equal(v.index.available, false);
  const text = renderText(v, { ...opts(f), columns: 80 });
  assert.match(text, /^eminzo \/ status/);
  assert.match(text, /the job index is not available \(missing\)/);
  assert.match(text, /→ there is no index yet/);
  const r = run(f, []);
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, /^status: the job index is not available \(missing\)/);
});

test('--watch: footer with the interval and q, stdin raw mode, q and Ctrl-C restore the terminal', async () => {
  for (const key of ['q', '\u0003']) {
    const f = full();
    const writes = [];
    const stdout = { isTTY: true, columns: 80, rows: 40, write: (t) => { writes.push(t); } };
    const raw = [];
    const listeners = {};
    const stdin = {
      isTTY: true,
      setRawMode: (on) => raw.push(on),
      resume() {}, pause() { raw.push('pause'); }, setEncoding() {},
      on: (event, fn) => { listeners[event] = fn; }, off: (event) => { delete listeners[event]; },
    };
    const ok = view(f);
    const done = watch({ all: false, repo: null, staleMinutes: 30 }, {
      stdout, stdin, env: { NO_COLOR: '1' }, read: () => ok, render: opts(f),
      setInterval: () => 7, clearInterval: () => {}, onSignal: () => () => {},
    });
    assert.equal(writes[0], '\u001b[?1049h\u001b[?25l');
    const frame = writes.find((w) => w.startsWith('\u001b[H'));
    assert.match(strip(frame), /refresh every 2s · q or Ctrl-C to quit/);
    assert.ok(!strip(frame).includes('\u001b'));
    assert.equal(raw[0], true);
    listeners.data(key);
    assert.equal(await done, 0);
    assert.equal(writes.at(-1), '\u001b[?25h\u001b[?1049l');
    assert.ok(raw.includes(false), 'raw mode is turned off');
    assert.equal(listeners.data, undefined);
  }
});

test('--watch keeps the footer when the frame is taller than the terminal', async () => {
  const f = full();
  const writes = [];
  const stdout = { isTTY: true, columns: 80, rows: 14, write: (t) => { writes.push(t); } };
  const handlers = {};
  const done = watch({ all: true, repo: null, staleMinutes: 30 }, {
    stdout, env: { NO_COLOR: '1' }, read: () => view(f, { all: true }), render: opts(f),
    setInterval: () => 1, clearInterval: () => {}, onSignal: (s, h) => { handlers[s] = h; return () => {}; },
  });
  const frame = strip(writes.find((w) => w.startsWith('\u001b[H')));
  const rows = frame.replace(/\u001b\[[A-Z]/g, '').split('\n').filter((r, i, a) => i < a.length - 1 || r.length);
  assert.ok(rows.length <= 14, `${rows.length} rows`);
  assert.match(frame, /more lines/);
  assert.match(frame, /refresh every 2s/);
  handlers.SIGTERM();
  assert.equal(await done, 0);
});

test('the header never exceeds the width: a long version is cut, at 40 columns too', () => {
  const f = full();
  for (const columns of [24, 40, 80]) {
    const text = renderText(view(f), { ...opts(f), version: 'v'.repeat(60), columns });
    const [head, rule] = text.split('\n');
    assert.ok(displayWidth(head) <= columns, `${columns}: ${head}`);
    assert.equal(displayWidth(rule), columns);
    assert.match(head, /^eminzo \/ status /);
  }
  const head = renderText(view(f), { ...opts(f), version: '1'.repeat(60), columns: 40 }).split('\n')[0];
  assert.equal(displayWidth(head), 40);
  assert.ok(head.endsWith('…'));
});

const watchRig = (f, extra = {}) => {
  const writes = [];
  const stdout = { isTTY: true, columns: 80, rows: 40, write: (t) => { writes.push(t); } };
  const raw = [];
  const stdin = { isTTY: true, setRawMode: (on) => raw.push(on), resume() {}, pause() {}, on() {}, off() {} };
  const handlers = {};
  const exits = [];
  const ok = view(f);
  const done = watch({ all: false, repo: null, staleMinutes: 30 }, {
    stdout, stdin, env: { NO_COLOR: '1' }, read: () => ok, render: opts(f),
    setInterval: () => 7, clearInterval: () => {},
    onSignal: (s, h) => { handlers[s] = h; return () => {}; },
    onExit: (h) => { exits.push(h); return () => { exits.length = 0; }; },
    ...extra,
  });
  return { writes, raw, handlers, exits, done };
};

test('--watch: SIGINT, SIGTERM and SIGHUP restore the screen, the cursor and raw mode', async () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const r = watchRig(full());
    assert.equal(r.exits.length, 1, 'an exit hook is registered');
    r.handlers[signal]();
    assert.equal(await r.done, 0);
    assert.equal(r.writes.at(-1), '\u001b[?25h\u001b[?1049l', signal);
    assert.equal(r.raw.at(-1), false, signal);
    assert.equal(r.exits.length, 0, 'the exit hook is removed on a normal stop');
  }
});

test('--watch: a process exit while watching (EPIPE, process.exit) restores the terminal synchronously', () => {
  const r = watchRig(full());
  assert.equal(r.exits.length, 1);
  const before = r.writes.length;
  r.exits[0]();
  assert.equal(r.writes.length, before + 1);
  assert.equal(r.writes.at(-1), '\u001b[?25h\u001b[?1049l');
  assert.equal(r.raw.at(-1), false);
  r.exits[0]();
  assert.equal(r.writes.length, before + 1, 'once');
  r.handlers.SIGINT();
});
