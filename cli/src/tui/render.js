// Draws a state as text: `render(state, { cols, rows, color, truecolor, logo, logoMode }) -> string` (lines joined by \n, never
// wider than `cols` or taller than `rows`). Without `color` the text has no escape codes at all (NO_COLOR).
//
// The look: a header (`eminzo / installer`, the version on the right), a rule, the logo with the wordmark on the Welcome step,
// a stepper, a section title with a brand bar, boxed panels with their title in the top border (two side by side when the
// terminal is wide, stacked when it is not), a note, and a footer rule with the keys and `[n/4]`. All colors come from theme.js.
//
// The logo is either the pre-rendered text (assets/brand/logo.json) or, with logoMode 'image', a blank box that the loop
// fills with a terminal image; `layout()` says where that box is.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_ROOT } from '../paths.js';
import { RUNTIME_LABELS } from '../runtimes.js';
import { NO_RUNTIME, STEPS, selectedRuntimes, selectedTools, stepOf } from './state.js';
import { makeTheme } from './theme.js';

export const MIN_COLS = 40;
export const MIN_ROWS = 10;
const MARGIN = 2;
const MAX_INNER = 116;
const SIDE_BY_SIDE = 96;
const LOGO_MIN_COLS = 90;
const LOGO_GAP = 3;
const TAGLINE = 'Your agent harness for software delivery.';
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

let shippedLogo;
/** The text logo shipped in the CLI (read once). */
export function loadLogo() {
  shippedLogo ??= JSON.parse(readFileSync(join(CLI_ROOT, 'assets', 'brand', 'logo.json'), 'utf8'));
  return shippedLogo;
}

let shippedMark;
/** The PNG the image protocols send (read once). */
export function loadMark() {
  shippedMark ??= readFileSync(join(CLI_ROOT, 'assets', 'brand', 'eminzo-logo.png'));
  return shippedMark;
}

const ANSI = /\u001b\[[0-9;]*m/g;
const visible = (s) => [...s.replace(ANSI, '')].length;
const padEnd = (s, n) => s + ' '.repeat(Math.max(0, n - visible(s)));

const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]?/g;

/**
 * Text that came from outside (an error message, a version on disk) made safe to print: whole escape sequences
 * (CSI, OSC such as a title or a clipboard write) are removed, then any control character becomes a space.
 */
export const clean = (text) => String(text ?? '').replace(OSC, '').replace(CSI, '').replace(/\u001b[^]?/g, '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/ {2,}/g, ' ').trim();

/** Cuts plain text to `n` columns (by code point, never inside a surrogate pair), ending in an ellipsis. */
function clip(s, n) {
  const chars = Array.from(s);
  return chars.length <= n ? s : `${chars.slice(0, Math.max(0, n - 1)).join('')}…`;
}

/** A line cut to `n` columns; one that carries our own color codes loses them rather than being cut in the middle of one. */
const fit = (line, n) => (visible(line) > n ? clip(line.replace(ANSI, ''), n) : line);

const cleanFiles = (files) => Object.fromEntries(Object.entries(files ?? {}).map(([k, v]) => [clean(k), { write: Number(v?.write) || 0, skipped: Number(v?.skipped) || 0 }]));
const cleanFound = (v) => ({ found: v?.found === true, version: v?.version ? clean(v.version) : null });
const cleanProbe = (v) => ({ found: v?.found === true ? true : v?.found === false ? false : null, version: v?.version ? clean(v.version) : null });

/** Every string a state carries, cleaned. */
function safe(state) {
  const env = state.env;
  return {
    ...state,
    version: clean(state.version),
    welcome: { files: cleanFiles(state.welcome?.files) },
    env: env && {
      runtimes: Object.fromEntries(Object.entries(env.runtimes ?? {}).map(([k, v]) => [clean(k), cleanFound(v)])),
      git: cleanProbe(env.git),
      gh: { ...cleanProbe(env.gh), signedIn: env.gh?.signedIn === true },
      complete: env.complete !== false,
      node: { version: clean(env.node?.version), ok: env.node?.ok === true },
    },
    runtimes: state.runtimes.map((r) => ({ ...r, id: clean(r.id), label: clean(r.label), version: r.version ? clean(r.version) : null })),
    error: state.error ? clean(state.error) : null,
    path: state.path && { ...state.path, shell: clean(state.path.shell), files: state.path.files.map(clean) },
    items: state.items.map((i) => ({ ...i, id: clean(i.id), label: clean(i.label), desc: clean(i.desc), size: clean(i.size), status: clean(i.status) })),
    rows: state.rows.map((r) => ({ ...r, id: clean(r.id), label: clean(r.label), note: clean(r.note) })),
  };
}

/** Plain text wrapped to `n` columns. */
function wrap(text, n) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > n) { lines.push(line); line = ''; }
    line = line ? `${line} ${word}` : word;
    while (Array.from(line).length > n) { const c = Array.from(line); lines.push(c.slice(0, n).join('')); line = c.slice(n).join(''); }
  }
  if (line) lines.push(line);
  return lines;
}

const newTerminalHint = (shell) => `Open a new terminal${shell ? ` (or run: exec ${shell})` : ''} so \`eminzo\` resolves to ~/.eminzo/bin`;

const NEXT_STEPS = (failedTools, newTerminal = null, th = null, width = 40) => [
  ...(newTerminal ? [...(th ? wrap(newTerminal, width) : [newTerminal]).map((l) => (th ? th.brand(l) : l)), ''] : []),
  ...(failedTools.length ? [`Retry what failed:  eminzo install --with ${failedTools.join(',')}`, ''] : []),
  '1. eminzo doctor      check this machine',
  '2. In a repository:   eminzo enable',
  '3. Nothing is on yet. To use one, add it to',
  '   ~/.eminzo/config.json:',
  '     "clarify":   { "enabled": true }    Clarify',
  '     "code_index": { "enabled": true }   CodeGraph',
  '     "memory":    { "enabled": true }    Engram',
  '   (eminzo job capabilities shows what is on)',
];

const MARK = { done: '✓', failed: '✗', warn: '!', pending: '·' };

// ---------- pieces ----------

/** A panel with its title in the top border: `┌─ Title ───┐ │ line │ └───┘`, `w` columns wide. */
function box(title, body, w, th, height = 0) {
  const t = clip(title, Math.max(1, w - 6));
  const top = th.border('┌─ ') + th.bold(t) + th.border(` ${'─'.repeat(Math.max(1, w - Array.from(t).length - 5))}┐`);
  const rows = [...body, ...Array(Math.max(0, height - body.length)).fill('')].map((line) => `${th.border('│')} ${padEnd(fit(line, w - 4), w - 4)} ${th.border('│')}`);
  return [top, ...rows, th.border(`└${'─'.repeat(w - 2)}┘`)];
}

/** Two boxes side by side (`gap` columns apart), the shorter one padded to the height of the taller. */
function pair(first, second, width, gap, th) {
  const wa = Math.floor((width - gap) / 2);
  const wb = width - gap - wa;
  const height = Math.max(first.lines.length, second.lines.length);
  const a = box(first.title, first.lines, wa, th, height);
  const b = box(second.title, second.lines, wb, th, height);
  return a.map((l, n) => `${padEnd(l, wa)}${' '.repeat(gap)}${b[n]}`);
}

/** The step badges joined by rules: the current one in brand, finished ones checked, the rest in secondary. */
function stepper(state, width, th) {
  const current = stepOf(state.screen);
  const running = state.screen === 'progress' || state.screen === 'summary';
  const items = STEPS.map((s, i) => {
    const n = i + 1;
    const done = n < current || (running && n === current);
    const here = n === current && !running;
    const glyph = here ? `[${String(n).padStart(2, '0')}]` : done ? '(✓)' : `(${String(n).padStart(2, '0')})`;
    return { n, here, label: s.label, glyph, gw: glyph.length, plainWidth: glyph.length + 1 + s.label.length, paint: (text) => (here ? th.brand(th.bold(text)) : done ? text : th.muted(text)) };
  });
  const full = items.reduce((n, it) => n + it.plainWidth, 0) + 3 * 5;
  const compact = width < full;
  const parts = items.map((it) => (compact && !it.here ? it.paint(it.glyph) : it.paint(`${it.glyph} ${it.label}`)));
  const used = items.reduce((n, it) => n + (compact && !it.here ? it.gw : it.plainWidth), 0);
  const gap = Math.max(1, Math.min(14, Math.floor((width - used - 2 * 3) / 3)));
  const rule = th.border('─'.repeat(gap));
  const line = parts.map((p, i) => (i ? ` ${rule} ${p}` : p)).join('');
  const lead = Math.max(0, Math.floor((width - visible(line)) / 2));
  return `${' '.repeat(lead)}${line}`;
}

const heading = (title, subtitle, th) => [`${th.brand('▎')} ${th.bold(title)}`, ...(subtitle ? [`  ${th.muted(subtitle)}`] : [])];
const note = (text, th, width) => wrap(text, width - 2).map((l, n) => `${n ? ' ' : th.brand('▎')} ${th.muted(l)}`);

function rowLine(row, th, tick, noteWidth) {
  const mark = row.state === 'running' ? th.brand(FRAMES[tick % FRAMES.length]) : row.state === 'done' ? th.ok(MARK.done) : row.state === 'warn' ? th.warn(MARK.warn) : row.state === 'failed' ? th.bad(MARK.failed) : th.muted(MARK.pending);
  const text = clip(row.note, noteWidth);
  return `${mark} ${padEnd(row.label, 30)}${row.state === 'failed' ? th.bad(text) : th.muted(text)}`;
}

/** [mark, label, status] rows as an aligned two-column list. */
function statusRows(rows, th) {
  const labelWidth = Math.max(...rows.map((r) => r.label.length));
  return rows.map((r) => {
    const mark = r.level === 'ok' ? th.ok('✓') : r.level === 'warn' ? th.warn('!') : th.muted('·');
    return `${mark} ${padEnd(r.label, labelWidth)}  ${th.muted('—')}  ${r.level === 'warn' ? th.warn(r.text) : r.level === 'ok' ? r.text : th.muted(r.text)}`;
  });
}

const FILES_OF = (state, ids) => ids.reduce((n, id) => ({ write: n.write + (state.welcome.files[id]?.write ?? 0), skipped: n.skipped + (state.welcome.files[id]?.skipped ?? 0) }), { write: 0, skipped: 0 });
const describeFiles = ({ write, skipped }) => [write ? `${write} file(s) to write` : 'files are up to date', ...(skipped ? [`${skipped} skipped (changed by you; --force overwrites)`] : [])].join(', ');

function environmentRows(state) {
  const env = state.env;
  if (!env) return [{ level: 'info', label: 'Environment', text: 'Checking…' }];
  const runtime = (id) => {
    const r = env.runtimes[id] ?? { found: false, version: null };
    return { level: r.found ? 'ok' : 'info', label: RUNTIME_LABELS[id] ?? id, text: r.found ? `Detected${r.version ? ` v${r.version}` : ''}` : 'Not found' };
  };
  const files = FILES_OF(state, Object.keys(state.welcome.files));
  const filesRow = !Object.keys(state.welcome.files).length ? { level: 'info', label: 'Existing files', text: 'Unknown' }
    : files.skipped ? { level: 'warn', label: 'Existing files', text: `${files.skipped} changed by you` }
      : { level: 'ok', label: 'Existing files', text: files.write ? `${files.write} to write` : 'Up to date' };
  const unknown = env.complete ? 'Unknown' : 'Checking…';
  return [
    runtime('claude'),
    runtime('codex'),
    env.gh.found === null ? { level: 'info', label: 'GitHub CLI', text: unknown } :
    { level: !env.gh.found ? 'info' : env.gh.signedIn ? 'ok' : 'warn', label: 'GitHub CLI', text: !env.gh.found ? 'Not installed' : env.gh.signedIn ? 'Signed in' : 'Not signed in (gh auth login)' },
    env.git.found === null ? { level: 'info', label: 'Git', text: unknown } :
    { level: env.git.found ? 'ok' : 'warn', label: 'Git', text: env.git.found ? `Found${env.git.version ? ` v${env.git.version}` : ''}` : 'Not found' },
    { level: env.node.ok ? 'ok' : 'warn', label: 'Node.js', text: env.node.ok ? `v${env.node.version}` : `v${env.node.version} (needs 22.13 or newer)` },
    filesRow,
  ];
}

// ---------- screens: each returns { title, subtitle, blocks, note } where blocks are one panel or a pair ----------

function welcomeScreen(state, { th }) {
  const installed = [
    `${th.ok('✓')} Factory skills`,
    `${th.ok('✓')} Specialized agents`,
    ...(state.mcp ? [`${th.ok('✓')} Read-only MCP server`] : []),
    `${th.muted('·')} Capabilities: CodeGraph, Engram ${th.muted('(you choose)')}`,
  ];
  return {
    title: 'Welcome to Eminzo',
    subtitle: 'Turn GitHub issues into reviewed, gated pull requests.',
    panels: [{ title: 'What will be installed', lines: installed }, { title: 'Environment check', lines: statusRows(environmentRows(state), th) }],
    note: 'Your repositories will not be modified.',
  };
}

function runtimesScreen(state, { th, inner }) {
  const lines = [];
  state.runtimes.forEach((r, n) => {
    const focus = n === state.cursor;
    const box_ = r.checked ? '[x]' : '[ ]';
    const status = r.found ? `Detected${r.version ? ` v${r.version}` : ''}` : (state.env ? 'Not found' : 'Checking…');
    lines.push(`${focus ? th.brand('>') : ' '} ${focus ? th.brand(box_) : box_} ${padEnd(r.label, 14)}${r.found ? status : th.muted(status)}`);
  });
  const missing = state.runtimes.filter((r) => r.checked && !r.found && state.env);
  const extra = [];
  if (missing.length) extra.push('', ...wrap(`! ${missing.map((r) => r.label).join(' and ')} not found here: its files are written, but the MCP server is not registered until it is installed.`, inner).map((l) => th.warn(l)));
  if (state.error) extra.push('', ...wrap(`! ${state.error}`, inner).map((l) => th.bad(l)));
  return {
    title: 'Choose your runtimes',
    subtitle: 'Eminzo installs its skills, agents and MCP server for each runtime you select.',
    panels: [{ title: 'Runtimes', lines: [...lines, ...extra] }],
    note: 'Detected runtimes are selected for you. Pick at least one.',
  };
}

function toolsScreen(state, { th, inner }) {
  const lines = [];
  state.items.forEach((item, n) => {
    const focus = n === state.cursor;
    const box_ = item.checked ? '[x]' : '[ ]';
    lines.push(`${focus ? th.brand('>') : ' '} ${focus ? th.brand(box_) : box_} ${padEnd(item.label, 11)}${padEnd(item.size, 10)}${th.muted(item.status)}`);
    lines.push(...wrap(item.desc, inner - 6).map((l) => `      ${th.muted(l)}`));
    if (n < state.items.length - 1) lines.push('');
  });
  if (!state.items.length) lines.push(th.muted('No optional tools in this build.'));
  return {
    title: 'Capabilities',
    subtitle: "Each one is installed if needed and turned on. Uncheck what you don't want.",
    panels: [{ title: 'Capabilities', lines }],
    note: 'Unchecked means not downloaded and turned off. Change any of them later with eminzo capabilities.',
  };
}

function reviewScreen(state, { th }) {
  const chosen = selectedRuntimes(state);
  const tools = state.items.filter((i) => i.checked);
  const off = state.items.filter((i) => !i.checked);
  const where = { claude: '~/.claude/skills, ~/.claude/agents', codex: '~/.agents/skills, ~/.codex/agents' };
  const written = [
    ...chosen.map((id) => `${th.ok('✓')} ${padEnd(RUNTIME_LABELS[id], 12)}${th.muted(where[id])}`),
    ...(state.mcp ? [`${th.ok('✓')} ${padEnd('MCP server', 12)}${th.muted(`"eminzo" in ${chosen.map((id) => RUNTIME_LABELS[id]).join(' and ')}`)}`] : []),
    `${th.ok('✓')} ${padEnd('Command', 12)}${th.muted('~/.eminzo/cli, ~/.eminzo/bin/eminzo')}`,
    `${th.ok('✓')} ${padEnd('Record', 12)}${th.muted('~/.eminzo/install.json')}`,
    ...(state.path ? [state.path.checked ? `${th.ok('✓')} ${padEnd('PATH', 12)}${th.muted(state.path.files.join(', '))}` : `${th.muted('·')} ${padEnd('PATH', 12)}${th.muted(state.path.onPath ? 'already on your PATH' : 'not changed')}`] : []),
    `${th.ok('✓')} ${padEnd('Config', 12)}${th.muted('~/.eminzo/config.json')}`,
    ...(tools.length ? [`  ${th.muted(`Turns on: ${tools.map((t) => t.label).join(', ')}`)}`] : []),
    ...(off.length ? [`  ${th.muted(`Turns off: ${off.map((t) => t.label).join(', ')}`)}`] : []),
    '',
    th.muted(describeFiles(FILES_OF(state, chosen))),
  ];
  const downloaded = tools.length
    ? [...tools.map((t) => `${th.ok('✓')} ${padEnd(t.label, 11)}${padEnd(t.size, 10)}${th.muted(`~/.eminzo/tools/${t.id}`)}`), '', th.muted('Pinned versions, checked against shipped checksums.')]
    : [th.muted('Nothing: no tools selected.'), '', th.muted('Later: eminzo install --with <tool>')];
  return {
    title: 'Review and install',
    subtitle: 'This is everything the installer will do.',
    panels: [{ title: 'Will be written', lines: written }, { title: 'Will be downloaded', lines: downloaded }],
    note: 'Your repositories will not be modified.',
  };
}

function progressScreen(state, { th, width, wide }) {
  void wide;
  return { title: 'Installing', subtitle: 'Nothing in your repositories is touched.', panels: [{ title: 'Progress', lines: state.rows.map((r) => rowLine(r, th, state.tick, Math.max(10, width - 40))) }], note: null };
}

function summaryScreen(state, { th, width, wide }) {
  const failed = state.rows.filter((r) => r.state === 'failed');
  const warned = state.rows.some((r) => r.state === 'warn');
  const failedTools = failed.filter((r) => r.id !== 'base').map((r) => r.id);
  const inner = (wide ? Math.floor((width - 2) / 2) : width) - 4;
  const result = state.rows.map((r) => rowLine(r, th, 0, Math.max(10, inner - 32)));
  for (const row of failed) {
    const full = wrap(`${row.label}: ${row.note}`, inner);
    if (full.length > 1) result.push('', ...full.map((l) => th.bad(l)));
  }
  if (failed.some((r) => r.id === 'base')) result.push('', 'Retry the base install:  eminzo install');
  if (warned) result.push('', 'Overwrite the skipped files:  eminzo install --force');
  return {
    title: failed.length || warned ? 'Done, with problems' : 'Done',
    subtitle: failed.length || warned ? 'Some steps need your attention.' : 'Eminzo is installed on this machine.',
    panels: [{ title: 'Result', lines: result }, { title: 'Next steps', lines: NEXT_STEPS(failedTools, state.rows.some((r) => r.id === 'path' && r.state === 'done') ? newTerminalHint(state.path?.shell) : null, th, inner) }],
    note: null,
  };
}

const KEYS = {
  welcome: [['Enter', 'Continue'], ['q', 'Quit']],
  runtimes: [['↑/↓', 'Move'], ['Space', 'Toggle'], ['Enter', 'Continue'], ['b', 'Back'], ['q', 'Quit']],
  tools: [['↑/↓', 'Move'], ['Space', 'Toggle'], ['Enter', 'Continue'], ['b', 'Back'], ['q', 'Quit']],
  review: [['Enter', 'Install'], ['b', 'Back'], ['q', 'Quit']],
  reviewPath: [['Enter', 'Install'], ['p', 'PATH'], ['b', 'Back'], ['q', 'Quit']],
  progress: [['Ctrl-C', 'Stop']],
  summary: [['Any key', 'Exit']],
};

function footer(state, width, th) {
  const hints = KEYS[state.screen === 'review' && state.path ? 'reviewPath' : state.screen].map(([k, label]) => `${th.brand(th.bold(k))} ${th.muted(label)}`).join(th.muted('  |  '));
  const count = th.muted(`[${stepOf(state.screen)}/4]`);
  const gap = width - visible(hints) - visible(count);
  return gap >= 1 ? `${hints}${' '.repeat(gap)}${count}` : fit(hints, width);
}

const SCREEN = { welcome: welcomeScreen, runtimes: runtimesScreen, tools: toolsScreen, review: reviewScreen, progress: progressScreen, summary: summaryScreen };

/**
 * @returns {{ text: string, logo: { row: number, col: number, cols: number, rows: number } | null }} the whole screen, and where the
 *   logo image goes (1-based cell) when `logoMode` is 'image' and the logo is on screen
 */
export function layout(raw, { cols, rows, color = false, truecolor = false, logo = loadLogo(), logoMode = 'text' }) {
  const state = safe(raw);
  const th = makeTheme({ color, truecolor });
  if (cols < MIN_COLS || rows < MIN_ROWS) {
    return { text: [`Terminal too small (${cols}x${rows}).`, `Make it at least ${MIN_COLS}x${MIN_ROWS}, or press q to quit.`].map((l) => clip(l, cols)).slice(0, rows).join('\n'), logo: null };
  }
  const width = Math.min(cols - MARGIN * 2, MAX_INNER);
  const left = Math.floor((cols - width) / 2);
  const wide = width >= SIDE_BY_SIDE;
  const screen = SCREEN[state.screen](state, { th, width, wide, inner: width - 4 });

  // The body, built from the top: heading, panels, note.
  const body = [];
  const wordmarkHeight = logo.height;
  const gapW = 2;
  const panelsOf = (list) => (list.length === 2 && wide
    ? pair(list[0], list[1], width, gapW, th)
    : list.flatMap((p, n) => [...(n ? [''] : []), ...box(p.title, p.lines, width, th)]));
  body.push(...heading(screen.title, screen.subtitle, th).map((l) => fit(l, width)), '', ...panelsOf(screen.panels));
  if (screen.note) body.push('', ...note(screen.note, th, width));

  const head = [`${th.brand(th.bold('eminzo'))} ${th.muted('/')} installer`];
  const version = th.muted(`v${state.version}`);
  head[0] += ' '.repeat(Math.max(1, width - visible(head[0]) - visible(version))) + version;
  head.push(th.border('─'.repeat(width)));
  const stepLine = stepper(state, width, th);

  const foot = [th.border('─'.repeat(width)), footer(state, width, th)];
  const room = rows - head.length - foot.length;
  const showLogo = state.screen === 'welcome' && cols >= LOGO_MIN_COLS && room >= wordmarkHeight + 2 + 1 + 1 + body.length + 1;
  const block = [];
  let logoAt = null;
  if (showLogo) {
    const art = color ? (truecolor ? logo.truecolor : logo.ansi256) : logo.mono;
    const textW = Math.max(visible('Eminzo'), TAGLINE.length);
    const total = logo.width + LOGO_GAP + textW;
    const lead = Math.max(0, Math.floor((width - total) / 2));
    const mid = Math.floor(wordmarkHeight / 2);
    for (let n = 0; n < wordmarkHeight; n += 1) {
      const art1 = logoMode === 'image' ? ' '.repeat(logo.width) : art[n];
      const words = n === mid - 1 ? th.bold('Eminzo') : n === mid ? th.muted(TAGLINE) : '';
      block.push(`${' '.repeat(lead)}${art1}${' '.repeat(LOGO_GAP)}${words}`);
    }
    if (logoMode === 'image') logoAt = { col: left + lead + 1, cols: logo.width, rows: wordmarkHeight };
    block.push('');
  }

  // Everything between the header and the footer; blank rows go before the footer, and what does not fit is cut.
  const available = rows - head.length - foot.length;
  let middle = [...(showLogo ? ['', ...block] : ['']), stepLine, '', ...body];
  // A short terminal first loses its blank separator rows, then whatever still does not fit.
  if (middle.length > available) { middle = middle.filter((l) => l !== ''); logoAt = null; }
  if (middle.length > available) middle.splice(Math.max(0, available - 1), middle.length, th.muted('…'));
  while (middle.length < available) middle.push('');
  const all = [...head, ...middle, ...foot];
  if (logoAt) logoAt.row = head.length + 2;
  const text = all.map((l) => `${' '.repeat(left)}${l}`).slice(0, rows).join('\n');
  return { text, logo: logoAt };
}

/** @returns {string} the whole screen, one line per row */
export const render = (state, options) => layout(state, options).text;

/** What stays on the normal screen after the installer closes: plain text, no color. */
export function closingText(raw) {
  const state = safe(raw);
  if (state.screen !== 'summary') return '';
  const failedTools = state.rows.filter((r) => r.state === 'failed' && r.id !== 'base').map((r) => r.id);
  const lines = state.rows.map((r) => `${MARK[r.state] ?? MARK.done} ${r.label}: ${r.note}`);
  if (failedTools.length) lines.push(`Retry: eminzo install --with ${failedTools.join(',')}`);
  if (state.rows.some((r) => r.id === 'path' && r.state === 'done')) lines.push(newTerminalHint(state.path?.shell));
  lines.push('Next: eminzo doctor');
  return `${lines.join('\n')}\n`;
}

export { NO_RUNTIME, selectedTools };
// The pieces the doctor report shares with the installer, so both have one look.
export { box, clip, fit, padEnd, visible, wrap };
