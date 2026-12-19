// The text of `eminzo status`, with the identity of the installer and of `eminzo doctor`: a header with the version, a
// rule, one titled box per section, status glyphs and a closing line with the counts.
//
// Why this lives in factory/lib and not in cli/src/tui: the engine is copied into cli/dist and into repositories that commit
// it, and factory code cannot import from cli/src. The palette and the box are therefore repeated here, in a few lines, and
// test/status-render.test.js fails when COLORS drifts from cli/src/tui/theme.js.
//
// Pure: no I/O, never wider than `columns`, no escape code unless `color` is on, and every text that comes from the index is
// cleaned here again (escape sequences removed with their payload, control characters turned into spaces).
import { ago, formatDuration } from '../activity.js';

// --- palette (same values as cli/src/tui/theme.js) -------------------------------------

export const COLORS = Object.freeze({ bg: '#0B1117', brand: '#39FF14', text: '#E6EDF3', muted: '#8B949E', border: '#303B45' });
export const STATUS = Object.freeze({ warn: '#D29922', bad: '#F85149' });

const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

/** The 256-color index closest to a `#rrggbb` color (6x6x6 cube or the gray ramp). */
function nearest256(hex) {
  const [r, g, b] = rgb(hex);
  const levels = [0, 95, 135, 175, 215, 255];
  const near = (v) => levels.reduce((best, l, i) => (Math.abs(l - v) < Math.abs(levels[best] - v) ? i : best), 0);
  const [ri, gi, bi] = [near(r), near(g), near(b)];
  const cube = [levels[ri], levels[gi], levels[bi]];
  const grayStep = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const gray = 8 + grayStep * 10;
  const dist = ([x, y, z]) => (x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2;
  return dist(cube) <= dist([gray, gray, gray]) ? 16 + 36 * ri + 6 * gi + bi : 232 + grayStep;
}

/** Paint functions; each returns its text unchanged when `color` is false. */
export function makeTheme({ color = false, truecolor = false } = {}) {
  const wrap = (code) => (text) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
  const fg = (hex) => wrap(truecolor ? `38;2;${rgb(hex).join(';')}` : `38;5;${nearest256(hex)}`);
  return { brand: fg(COLORS.brand), muted: fg(COLORS.muted), border: fg(COLORS.border), warn: fg(STATUS.warn), bad: fg(STATUS.bad), bold: wrap('1'), plain: (t) => t };
}

// --- text: cleaning and width ----------------------------------------------------------

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u001b\u009b]\[[0-?]*[ -/]*[@-~]/g;
/** Display text from the index or a config: no control characters (ESC included), one line, bounded. */
export const clean = (text, max = 200) => {
  const chars = [...String(text ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};
/** `clean` after the escape sequences of the text (with their payload) are removed. */
const safe = (text, max = 200) => clean(String(text ?? '').replace(ANSI, ''), max);
const stripAnsi = (text) => text.replace(ANSI, '');

// Width on a terminal, by grapheme (a ZWJ sequence, a flag or a letter with its accents is one cell group).
// East Asian Wide/Fullwidth: JavaScript has no property for it, so the blocks are listed; emoji come from Unicode properties.
const EAST_ASIAN_WIDE = [[0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x20000, 0x3fffd]];
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ZERO_WIDTH = /^[\p{M}\p{Cf}]$/u;
const EMOJI = /\p{Emoji_Presentation}|\p{Regional_Indicator}/u;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const graphemes = (text) => [...SEGMENTER.segment(String(text))].map((part) => part.segment);
/** Columns one grapheme takes: 0 for a lone mark, 2 for an emoji (default presentation, flag, ZWJ sequence or followed by U+FE0F) and for East Asian wide characters, else 1. */
function graphemeWidth(g) {
  const chars = [...g];
  const base = chars.find((c) => !ZERO_WIDTH.test(c));
  if (base === undefined) return 0;
  if (EMOJI.test(g) || (PICTOGRAPH.test(g) && (g.includes('‍') || g.includes('️')))) return 2;
  const cp = base.codePointAt(0);
  return EAST_ASIAN_WIDE.some(([lo, hi]) => cp >= lo && cp <= hi) ? 2 : 1;
}
/** Columns a text takes on a terminal. */
export const displayWidth = (text) => graphemes(text).reduce((n, g) => n + graphemeWidth(g), 0);
/** `text` cut to at most `columns` columns, ending in `…` when something was dropped. */
export function fit(text, columns) {
  if (displayWidth(text) <= columns) return text;
  let out = ''; let used = 0;
  for (const g of graphemes(text)) {
    const w = graphemeWidth(g);
    if (used + w > columns - 1) break;
    out += g; used += w;
  }
  return `${out}…`;
}
const pad = (text, width) => text + ' '.repeat(Math.max(0, width - displayWidth(stripAnsi(text))));
/** Words broken into lines of at most `limit` columns; a word wider than the line is cut. */
function wrap(text, limit) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ').filter(Boolean)) {
    const piece = fit(word, limit);
    if (line && displayWidth(line) + 1 + displayWidth(piece) > limit) { lines.push(line); line = ''; }
    line = line ? `${line} ${piece}` : piece;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/** A row from `[text, paint]` parts; what does not fit is cut with `…` at the part that overflows, the rest is dropped. */
function row(parts, width) {
  let left = width;
  let out = '';
  for (const [text, paint = (t) => t] of parts) {
    if (left <= 0) break;
    const w = displayWidth(text);
    if (w <= left) { out += paint(text); left -= w; continue; }
    out += paint(fit(text, left));
    break;
  }
  return out;
}

/** `┌─ Title ───┐ │ line │ └───┘`, `width` columns wide, the lines already fitted to `width - 4`. */
function box(title, body, width, th) {
  const t = fit(title, Math.max(1, width - 6));
  const top = th.border('┌─ ') + th.bold(t) + th.border(` ${'─'.repeat(Math.max(1, width - displayWidth(t) - 5))}┐`);
  const rows = body.map((line) => `${th.border('│')} ${pad(line, width - 4)} ${th.border('│')}`);
  return [top, ...rows, th.border(`└${'─'.repeat(width - 2)}┘`)];
}

// --- the view ---------------------------------------------------------------------------

const MAX_WIDTH = 100;
const MIN_WIDTH = 24;
const GLYPH = { waiting: '◆', running: '●', stuck: '!', held: '✗', done: '✓', free: '✓', busy: '●', stale: '!', off: '·', none: '·' };
const spanText = (ms) => (!Number.isFinite(ms) || ms < 60_000 ? '<1m' : formatDuration(ms));
const money = (job) => (job.cost_usd === null || job.cost_usd === undefined ? 'cost n/a' : `$${job.cost_usd.toFixed(2)}`);
const count = (n, noun) => `${n} ${noun}`;
const two = (n) => String(n).padStart(2, '0');

/** `status: the job index is not available (reason): action`, the line the command writes to stderr. */
export function unavailableLine(view) {
  const { reason, action } = view.index;
  return `status: the job index is not available (${clean(reason, 20)}): ${clean(action, 200)}`;
}

/** The last line of a frame of `--watch`. */
export function watchFooter({ color = false, truecolor = false, columns = 80, seconds = 2 } = {}) {
  const th = makeTheme({ color, truecolor });
  return th.muted(fit(`refresh every ${seconds}s · q or Ctrl-C to quit`, Math.max(MIN_WIDTH, Math.min(columns, MAX_WIDTH))));
}

/**
 * The view as text, ending in a newline. `columns` is the width of the terminal (at most 100 are used); `home` is shortened to `~`;
 * `indexFile`, `repo` and `all` describe what was asked, for the context line.
 */
export function renderStatus(view, { color = false, truecolor = false, columns = 100, now, version = null, home = null, indexFile = null, repo = null, all = false } = {}) {
  const th = makeTheme({ color, truecolor });
  const width = Math.max(MIN_WIDTH, Math.min(Number.isFinite(columns) ? Math.floor(columns) : MAX_WIDTH, MAX_WIDTH));
  const inner = width - 4;
  const at = Number.isFinite(now) ? now : (Date.parse(view?.generated_at) || Date.now());
  const stale = Number.isFinite(view?.stale_minutes) ? view.stale_minutes : 30;
  const tilde = (text) => (home ? text.split(`${home}/`).join('~/') : text);

  const head = `${th.brand(th.bold('eminzo'))} ${th.muted('/')} status`;
  const headWidth = displayWidth(stripAnsi(head));
  // The version gets what the title leaves, with one space between them: it is cut before the header can pass the width.
  const verText = version ? fit(`v${safe(version, 60)}`, Math.max(1, width - headWidth - 1)) : '';
  const ver = verText ? th.muted(verText) : '';
  const verWidth = displayWidth(verText);
  const lines = [head + ' '.repeat(Math.max(1, width - headWidth - verWidth)) + ver, th.border('─'.repeat(width))];

  if (!view?.index?.available) {
    const { reason, action } = view?.index ?? {};
    const body = [row([['✗ ', th.bad], [`the job index is not available (${safe(reason, 20)})`]], inner),
      ...wrap(`→ ${safe(action, 200)}`, inner).map((l) => th.brand(l))];
    lines.push('', ...box('Index', body, width, th));
    return `${lines.join('\n')}\n`;
  }

  const waiting = view.waiting ?? [];
  const active = view.active ?? [];
  const held = view.held ?? [];
  const finished = view.finished ?? null;
  const bases = new Map((view.repositories ?? []).map((r) => [r.repository, r.base_branch]));
  const short = inner < 64;
  const repoOf = (j) => { const name = safe(j.repository, 120); return short && name.includes('/') ? name.slice(name.indexOf('/') + 1) : name; };
  const ageTone = (ms) => (!Number.isFinite(ms) ? th.muted : ms > 4 * stale * 60_000 ? th.bad : ms > stale * 60_000 ? th.warn : th.muted);
  const issue = (j) => (Number.isSafeInteger(j.issue) ? `#${j.issue}` : '');
  const parts = (...items) => items.filter((p) => p && p[0] !== '' && p[0] !== undefined);
  // The first row of a job: glyph, repository, id, issue, then the title, which is what gets cut.
  const first = (glyph, tone, j) => row(parts([`${glyph} `, tone], [`${repoOf(j)} `, th.bold], [`${safe(j.id, 120)}  `], [issue(j) ? `${issue(j)}  ` : '', th.muted], [safe(j.title, 200)]), inner);
  const sep = [' · ', th.border];
  const since = (j) => (j.stage_since && Number.isFinite(Date.parse(j.stage_since)) ? at - Date.parse(j.stage_since) : NaN);
  const section = (title, items, build) => {
    if (!items.length) { lines.push('', row([[`${GLYPH.none} ${title}  `, th.muted], ['none', th.muted]], width)); return; }
    const body = [];
    for (const j of items) body.push(...build(j));
    lines.push('', ...box(`${title} (${items.length})`, body, width, th));
  };

  // context: where it was read from, what was asked, when
  const read = new Date(at);
  const context = [indexFile ? `index ${tilde(safe(indexFile, 300))}` : null, repo ? `repo ${safe(repo, 100)}` : 'all repositories',
    all ? 'finished: last 24h' : null, `read ${two(read.getHours())}:${two(read.getMinutes())}:${two(read.getSeconds())}`].filter(Boolean).join(' · ');
  lines.push(row([[context, th.muted]], width));

  const total = waiting.length + active.length + held.length + (finished?.length ?? 0);
  if (total === 0) lines.push('', `${th.brand(GLYPH.done)} ${th.brand('Nothing waiting. All quiet.')}`);
  else {
    section('Waiting on you', waiting, (j) => {
      const age = since(j);
      const out = [first(GLYPH.waiting, th.brand, j),
        row(parts(['  '], [safe(j.stage, 40), th.muted], Number.isSafeInteger(j.pr) ? [` · PR #${j.pr}`, th.muted] : null, Number.isFinite(age) ? sep : null,
          Number.isFinite(age) ? [`waiting ${spanText(age)}`, ageTone(age)] : null), inner)];
      if (j.note) out.push(row([['  note: ', th.muted], [safe(j.note, 300), th.muted]], inner));
      if (j.next) out.push(...wrap(`→ ${safe(j.next, 300)}`, inner - 2).map((l) => `  ${th.brand(l)}`));
      return out;
    });
    section('Running', active, (j) => {
      const round = Number.isSafeInteger(j.round) ? `r${j.round}/${Number.isSafeInteger(j.max_rounds) ? j.max_rounds : '?'}` : '';
      const agents = (j.agents ?? []).map((a) => safe(a, 40)).join(', ');
      const idle = j.last_activity ? at - Date.parse(j.last_activity) : NaN;
      const age = since(j);
      const bits = [[safe(j.stage, 40), th.muted], round ? [round, th.muted] : null, Number.isFinite(age) ? [`in stage ${spanText(age)}`, th.muted] : null,
        agents ? [agents, th.muted] : null, j.last_activity ? [`active ${ago(j.last_activity, at)}`, ageTone(idle)] : null, [money(j), th.muted]].filter(Boolean);
      const detail = ['  '].map((s) => [s]);
      bits.forEach((b, i) => { if (i) detail.push(sep); detail.push(b); });
      const out = [first(j.possibly_stuck ? GLYPH.stuck : GLYPH.running, j.possibly_stuck ? th.warn : th.brand, j), row(detail, inner)];
      if (j.possibly_stuck) out.push(row([['  ! possibly stuck: no activity for ', th.warn], [spanText(idle), th.warn]], inner));
      return out;
    });
    section('Held by a broken base', held, (j) => {
      const branch = bases.get(j.repository) ?? 'the base branch';
      const fix = j.held?.fix_issue ? `waiting for #${j.held.fix_issue}` : 'no fix issue yet';
      const held_since = j.held?.since ? (ago(j.held.since, at) || safe(j.held.since, 40)) : '';
      return [first(GLYPH.held, th.bad, j), row(parts(['  '], [`${safe(branch, 100)} is broken: ${fix}`, th.muted], held_since ? sep : null, held_since ? [`since ${held_since}`, th.muted] : null), inner)];
    });
    if (finished) {
      section('Recently finished', finished, (j) => {
        const when = j.finished ?? j.updated;
        return [first(GLYPH.done, th.muted, j), row(parts(['  '], [safe(j.stage, 40), th.muted], when ? sep : null, when ? [ago(when, at), th.muted] : null, sep, [money(j), th.muted]), inner)];
      });
    }
  }

  // the checks slot
  const slot = view.checks ?? { state: 'off' };
  const state = ['free', 'busy', 'stale', 'off'].includes(slot.state) ? slot.state : 'off';
  const holder = slot.holder
    ? ` by ${[slot.holder.repository ? safe(slot.holder.repository, 120) : 'another repository', slot.holder.job ? safe(slot.holder.job, 120) : '', slot.holder.kind ? `(${safe(slot.holder.kind, 10)})` : ''].filter(Boolean).join(' ')}${slot.holder.started ? ` since ${ago(slot.holder.started, at) || safe(slot.holder.started, 40)}` : ''}`
    : '';
  const slotTone = state === 'free' ? th.brand : state === 'off' ? th.muted : th.warn;
  const slotText = state === 'free' ? 'Slot free: nothing holds the checks' : state === 'off' ? 'Slot off: no checks lock is configured' : `Slot ${state}${holder}`;
  lines.push('', ...box('Checks', wrap(slotText, inner - 2).map((l, i) => (i === 0 ? `${slotTone(GLYPH[state])} ${l}` : `  ${l}`)), width, th));

  // totals and the closing line
  const t = view.totals ?? { jobs: 0, cost_usd: 0, cost_unavailable: 0 };
  if (t.jobs) {
    lines.push('', row([[`${count(t.jobs, t.jobs === 1 ? 'job' : 'jobs')} not finished · $${Number(t.cost_usd).toFixed(2)} known cost${t.cost_unavailable ? ` · ${t.cost_unavailable} without a cost` : ''}`, th.muted]], width));
  }
  const closing = [count(waiting.length, 'waiting'), count(active.length, 'running'), count(held.length, 'held'), `checks ${state}`].join(' · ');
  const stuck = active.some((j) => j.possibly_stuck);
  lines.push('', th.border('─'.repeat(width)), (held.length || state === 'stale' ? th.bad : stuck || state === 'busy' ? th.warn : th.brand)(fit(closing, width)));
  return `${lines.join('\n')}\n`;
}
