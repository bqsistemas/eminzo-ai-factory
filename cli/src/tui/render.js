// Draws a state as text: `render(state, { cols, rows, color, truecolor, logo }) -> string` (lines joined by \n, never wider than
// `cols` or taller than `rows`). Without `color` the text has no escape codes at all (NO_COLOR). The logo is the pre-rendered
// ANSI text shipped in assets/brand/logo.json; it shows on the right only when the terminal is wide and tall enough.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_ROOT } from '../paths.js';

export const MIN_COLS = 40;
export const MIN_ROWS = 10;
const LOGO_MIN_COLS = 100;
const MARGIN = 2;
const GAP = 4;
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

let shippedLogo;
/** The logo shipped in the CLI (read once). */
export function loadLogo() {
  shippedLogo ??= JSON.parse(readFileSync(join(CLI_ROOT, 'assets', 'brand', 'logo.json'), 'utf8'));
  return shippedLogo;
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
export const clean = (text) => String(text ?? '').replace(OSC, '').replace(CSI, '').replace(/\u001b[^]?/g, '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();

/** Cuts plain text to `n` columns (by code point, never inside a surrogate pair), ending in an ellipsis. */
function clip(s, n) {
  const chars = Array.from(s);
  return chars.length <= n ? s : `${chars.slice(0, Math.max(0, n - 1)).join('')}…`;
}

/** Every string a state carries, cleaned. */
function safe(state) {
  return {
    ...state,
    version: clean(state.version),
    welcome: { bullets: state.welcome.bullets.map(clean), plan: clean(state.welcome.plan) },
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

function palette({ color, truecolor }) {
  const on = (code) => (text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  return {
    brand: on(truecolor ? '38;2;45;212;191' : '38;5;43'),
    bold: on('1'),
    dim: on('2'),
    ok: on('32'),
    bad: on('31'),
    warn: on('33'),
  };
}

const NEXT_STEPS = (failedTools) => [
  ...(failedTools.length ? [`Retry what failed:  eminzo install --with ${failedTools.join(',')}`, ''] : []),
  'Next steps',
  '  1. eminzo doctor      check this machine',
  '  2. In a repository:   eminzo enable',
  '  3. Nothing is on yet. To use one, add it to ~/.eminzo/config.json:',
  '       "clarify": { "enabled": true }        Clarify',
  '       "code_index": { "enabled": true }     CodeGraph',
  '       "memory": { "enabled": true }         Engram',
  '     (eminzo job capabilities shows what is on)',
];

const MARK = { done: '✓', failed: '✗', warn: '!', pending: '·' };

function rowLine(row, p, tick, noteWidth) {
  const mark = row.state === 'running' ? p.brand(FRAMES[tick % FRAMES.length]) : row.state === 'done' ? p.ok(MARK.done) : row.state === 'warn' ? p.warn(MARK.warn) : row.state === 'failed' ? p.bad(MARK.failed) : p.dim(MARK.pending);
  const note = clip(row.note, noteWidth);
  return `${mark} ${padEnd(row.label, 32)}${row.state === 'failed' ? p.bad(note) : p.dim(note)}`;
}

function bodyOf(state, width, rows, p) {
  const compact = rows < 24;
  const lines = [];
  switch (state.screen) {
    case 'welcome': {
      lines.push(p.bold(`Eminzo ${state.version}`), '');
      lines.push(...wrap('The software factory: a GitHub issue becomes a reviewed, gated pull request through Claude Code or Codex.', width), '');
      lines.push('This installer puts in your home folder:');
      for (const b of state.welcome.bullets) lines.push(...wrap(`- ${b}`, width - 2).map((l, n) => (n ? `  ${l}` : `  ${l}`)));
      lines.push(`  - optional tools in ~/.eminzo/tools (you choose next)`, '');
      lines.push(state.welcome.plan, '', 'Nothing in your repositories is touched.');
      break;
    }
    case 'components': {
      lines.push(p.bold('What to install'), '');
      state.items.forEach((item, n) => {
        const focus = n === state.cursor;
        const box = item.checked ? '[x]' : '[ ]';
        const meta = item.locked ? 'required' : `${item.size}  ${item.status}`;
        const head = `${focus ? p.brand('>') : ' '} ${focus ? p.brand(box) : box} ${padEnd(item.label, 20)}`;
        lines.push(`${head}${item.locked ? p.dim(meta) : meta}`);
        if (!compact) lines.push(...wrap(item.desc, width - 6).map((l) => `      ${p.dim(l)}`));
      });
      lines.push('', ...wrap('Installing does not switch anything on: capabilities stay off until you enable them (eminzo job capabilities shows them).', width));
      break;
    }
    case 'progress': {
      lines.push(p.bold('Installing'), '');
      for (const row of state.rows) lines.push(rowLine(row, p, state.tick, Math.max(10, width - 35)));
      break;
    }
    case 'summary': {
      const failed = state.rows.filter((r) => r.state === 'failed');
      const warned = state.rows.some((r) => r.state === 'warn');
      lines.push(p.bold(failed.length || warned ? 'Done, with problems' : 'Done'), '');
      for (const row of state.rows) lines.push(rowLine(row, p, 0, Math.max(10, width - 35)));
      for (const row of failed) {
        const full = wrap(`${row.label}: ${row.note}`, width - 2);
        if (full.length > 1) lines.push('', ...full.map((l) => p.bad(l)));
      }
      lines.push('');
      const failedTools = failed.filter((r) => r.id !== 'base').map((r) => r.id);
      lines.push(...(failed.some((r) => r.id === 'base') ? ['Retry the base install:  eminzo install', ''] : []));
      lines.push(...(warned ? ['Overwrite the skipped files:  eminzo install --force', ''] : []));
      lines.push(...NEXT_STEPS(failedTools));
      break;
    }
    default:
  }
  return lines;
}

const FOOTER = {
  welcome: 'Enter continue · q quit',
  components: '↑/↓ or j/k move · space toggle · Enter install · Esc cancel',
  progress: 'Installing… Ctrl-C stops',
  summary: 'Press any key to exit',
};

const STEP = { welcome: 1, components: 2, progress: 3, summary: 4 };

/** @returns {string} the whole screen, one line per row */
export function render(raw, { cols, rows, color = false, truecolor = false, logo = loadLogo() }) {
  const state = safe(raw);
  const p = palette({ color, truecolor });
  if (cols < MIN_COLS || rows < MIN_ROWS) {
    return [`Terminal too small (${cols}x${rows}).`, `Make it at least ${MIN_COLS}x${MIN_ROWS}, or press q to quit.`].map((l) => clip(l, cols)).slice(0, rows).join('\n');
  }
  const art = color ? (truecolor ? logo.truecolor : logo.ansi256) : logo.mono;
  const showLogo = cols >= LOGO_MIN_COLS && rows >= logo.height + 4;
  const width = (showLogo ? cols - logo.width - GAP : cols) - MARGIN * 2;
  const head = `${p.brand(p.bold('Eminzo'))} ${p.dim('installer')}`;
  const step = p.dim(`step ${STEP[state.screen]} of 4`);
  const gap = Math.max(1, width - visible(head) - visible(step));
  const body = bodyOf(state, width, rows, p).map((l) => (visible(l) > width ? clip(l.replace(ANSI, ''), width) : l));
  const left = [`${head}${' '.repeat(gap)}${step}`, '', ...body];
  const footerAt = rows - 1;
  if (left.length > footerAt) left.splice(footerAt - 1, left.length, p.dim('…'));
  const lines = [];
  for (let n = 0; n < footerAt; n += 1) {
    const text = left[n] ?? '';
    const art1 = showLogo && n >= 2 ? art[n - 2] : undefined;
    lines.push(art1 === undefined ? `${' '.repeat(MARGIN)}${text}` : `${' '.repeat(MARGIN)}${padEnd(text, width + GAP)}${art1}`);
  }
  lines.push(`${' '.repeat(MARGIN)}${p.dim(clip(FOOTER[state.screen], width))}`);
  return lines.join('\n');
}

/** What stays on the normal screen after the installer closes: plain text, no color. */
export function closingText(raw) {
  const state = safe(raw);
  if (state.screen !== 'summary') return '';
  const failedTools = state.rows.filter((r) => r.state === 'failed' && r.id !== 'base').map((r) => r.id);
  const lines = state.rows.map((r) => `${MARK[r.state] ?? MARK.done} ${r.label}: ${r.note}`);
  if (failedTools.length) lines.push(`Retry: eminzo install --with ${failedTools.join(',')}`);
  lines.push('Next: eminzo doctor');
  return `${lines.join('\n')}\n`;
}
