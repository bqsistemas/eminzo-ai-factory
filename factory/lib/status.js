// factory/bin/status (`eminzo status`): the jobs of every repository of this machine in one terminal view.
//
//   status [--watch] [--json] [--repo <owner/name>] [--all] [--stale <minutes>]
//
// Read-only: it reads the local job index through readIndex() (index-read.js, never opens it for writing) and, per
// repository, only `base` of `<local_path>/factory/config.json`. No network, no gh, no git, nothing written.
// Sections, in order: waiting for a person, in progress (by repository), held by a broken base, (--all) recently
// finished, then the checks slot and the totals. "Possibly stuck" is a heuristic: nothing writes a heartbeat, so it
// is derived from the stage and the last recorded activity (`updated` or the entry to the current stage).
// Every text that comes from the index or a config is cleaned of control characters before it is written.
//
// Exit 0 the view was shown (also empty, and Ctrl+C of --watch), 1 the index is unavailable or --repo is not in it,
// 2 wrong use (including --watch without a terminal).
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { activeAgents, ago, costAvailable, formatDuration } from '../activity.js';
import { checksLockPath } from './checks-lock.js';
import { indexPath } from './index-db.js';
import { readIndex } from './index-read.js';
import { DONE_PER_REPOSITORY, publicJob, slotState } from './product-view.js';
import { Usage, baseRef, isMain, runCli } from './util.js';

const USAGE = 'status [--watch] [--json] [--repo <owner/name>] [--all] [--stale <minutes>]';
const REPO = /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/;
export const DEFAULT_STALE_MINUTES = 30;
const WATCH_MS = 2000;
const RECENT_MS = 24 * 3600 * 1000;
const WAITING_STAGES = new Set(['needs-info', 'spec-review', 'needs-human', 'awaiting-merge']);

// OWN is the condition of product-view.js: a row another repository executed for this one is not shown.
const OWN = '(executed_by_repository_id IS NULL OR executed_by_repository_id = repository_id)';

const ACTIONS = Object.freeze({
  off: 'remove EMINZO_INDEX_PATH=off',
  missing: 'there is no index yet: run a job, or run `eminzo job index rebuild` in a repository',
  'no-sqlite': 'use Node.js 22.13 or newer',
  schema: 'run `eminzo job index rebuild` in each repository, or update eminzo',
  busy: 'try again in a moment',
  error: 'run `eminzo job index rebuild`',
});

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]+/g;
/** Display text from the index or a config: no control characters (ESC included), one line, bounded. */
export const clean = (text, max = 200) => {
  const chars = [...String(text ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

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
function fit(text, columns) {
  if (displayWidth(text) <= columns) return text;
  let out = ''; let used = 0;
  for (const g of graphemes(text)) {
    const w = graphemeWidth(g);
    if (used + w > columns - 1) break;
    out += g; used += w;
  }
  return `${out}…`;
}
/** A line broken at spaces so each piece fits `limit` columns; continuation lines are indented; a word wider than the line is cut. */
function wrapLine(text, limit) {
  if (displayWidth(text) <= limit) return [text];
  const indent = /^ */.exec(text)[0].length;
  const cont = ' '.repeat(Math.min(indent + 4, Math.floor(limit / 3)));
  const parts = text.slice(indent).split(/( +)/);
  const out = [];
  let cur = ' '.repeat(indent);
  let has = false;
  for (let i = 0; i < parts.length; i += 2) {
    const word = parts[i];
    const sep = i > 0 ? parts[i - 1] : '';
    if (!has) { cur += fit(word, limit - indent); has = true; }
    else if (displayWidth(cur) + displayWidth(sep) + displayWidth(word) <= limit) cur += sep + word;
    else { out.push(cur); cur = cont + fit(word, limit - cont.length); }
  }
  out.push(cur);
  return out;
}

/** `{ watch, json, repo, all, staleMinutes }`; throws Usage for anything else. */
export function parseArgs(argv) {
  const out = { watch: false, json: false, repo: null, all: false, staleMinutes: DEFAULT_STALE_MINUTES };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--watch') out.watch = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--all') out.all = true;
    else if (arg === '--repo' || arg === '--stale') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Usage(`${arg} needs a value (${USAGE})`);
      i++;
      if (arg === '--repo') {
        if (!REPO.test(value)) throw new Usage(`--repo takes <owner/name> or a repository folder slug (${USAGE})`);
        out.repo = value.toLowerCase();
      } else {
        const n = /^\d{1,4}$/.test(value) ? Number(value) : NaN;
        if (!(n >= 1 && n <= 1440)) throw new Usage(`--stale takes a whole number of minutes from 1 to 1440 (${USAGE})`);
        out.staleMinutes = n;
      }
    } else throw new Usage(`unknown option: ${clean(arg, 60)} (${USAGE})`);
  }
  if (out.watch && out.json) throw new Usage(`--watch cannot be used with --json (${USAGE})`);
  return out;
}

/** The base branch of a checkout, from its factory/config.json only; null when it cannot be read or does not validate. */
export function readBaseBranch(localPath) {
  if (typeof localPath !== 'string' || !isAbsolute(localPath)) return null;
  try {
    const config = JSON.parse(readFileSync(join(localPath, 'factory', 'config.json'), 'utf8'));
    return clean(baseRef(config).branch, 100) || null;
  } catch {
    return null;
  }
}

const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/** The command that follows for a job that waits for a person, as the SKILL's "Next:" table says. */
export function nextCommand(job) {
  const p = job.provider === 'codex' ? '$eminzo-factory' : '/eminzo-factory';
  const issue = Number.isSafeInteger(job.issue) ? job.issue : '<n>';
  const pr = Number.isSafeInteger(job.pr) ? `#${job.pr}` : null;
  switch (job.stage) {
    case 'needs-info': return `the issue author answers on #${issue}, then ${p} run`;
    case 'spec-review': return `${p} approve-spec ${issue}  or  ${p} revise-spec ${issue} <notes>`;
    case 'needs-human':
      return pr
        ? `merge ${pr}, then ${p} run; or comment on ${pr} and ${p} rework ${issue}`
        : `read the note, then ${p} rework ${issue}`;
    case 'awaiting-merge': return `a person merges ${pr ?? 'the PR'}, then ${p} run`;
    default: return '';
  }
}

/** The closed set of fields of a job the view shows: publicJob() narrowed, every text cleaned and bounded. */
function shape(raw, repository) {
  const p = publicJob(raw);
  const out = { id: clean(p.id, 120), repository: clean(repository, 120) };
  for (const key of ['issue', 'pr', 'round', 'max_rounds']) if (Number.isSafeInteger(p[key])) out[key] = p[key];
  for (const key of ['title', 'stage', 'provider', 'note', 'cost_status', 'started', 'finished', 'updated', 'stage_since']) {
    if (typeof p[key] === 'string') out[key] = clean(p[key], key === 'note' ? 300 : 200);
  }
  out.cost_usd = costAvailable(p) ? p.cost_usd : null;
  return out;
}

const time = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : t; };

const resolveNow = (now) => {
  const value = typeof now === 'function' ? now() : now;
  const n = value instanceof Date ? value.getTime() : Number(value);
  return Number.isFinite(n) ? n : Date.now();
};

const emptyView = (generated, staleMinutes, index, checks) => ({
  schema: 1, generated_at: generated, stale_minutes: staleMinutes, index, repositories: [], waiting: [], active: [], held: [],
  checks, totals: { jobs: 0, cost_usd: 0, cost_unavailable: 0 },
});

/** The checks slot as the view shows it: free, busy, stale or off (no lock file configured). */
function checksOf(env) {
  if (!checksLockPath(env)) return { state: 'off' };
  return slotState(env);
}

/**
 * The view of the jobs of every repository in the index. `now` is a number, a Date or a function; `readConfig(localPath)`
 * gives the base branch of a checkout (null when unknown). Never writes. When `repo` is not in the index the view has
 * `missing_repo`.
 */
export function readStatus({ env = process.env, now = Date.now, all = false, repo = null, staleMinutes = DEFAULT_STALE_MINUTES, readConfig = readBaseBranch } = {}) {
  const at = resolveNow(now);
  const generated = new Date(at).toISOString();
  const checks = checksOf(env);
  const wanted = repo ? String(repo).toLowerCase() : null;
  const cutoff = new Date(at - RECENT_MS).toISOString();
  const found = readIndex(indexPath(env), (db) => ({
    repositories: db.prepare('SELECT id, local_path FROM repository').all(),
    open: db.prepare(`SELECT repository_id, job_key, data FROM job WHERE ${OWN} AND state != 'done' ORDER BY repository_id, job_key`).all(),
    done: all
      ? db.prepare(`SELECT repository_id, job_key, data FROM job WHERE ${OWN} AND state = 'done' AND COALESCE(finished_at, updated_at) >= ? ORDER BY COALESCE(finished_at, updated_at) DESC, job_key DESC`).all(cutoff)
      : [],
  }));
  if (!found.available) {
    return emptyView(generated, staleMinutes, { available: false, reason: found.reason, action: ACTIONS[found.reason] ?? ACTIONS.error }, checks);
  }
  const { repositories, open, done } = found.value;
  const view = emptyView(generated, staleMinutes, { available: true }, checks);
  const known = new Map(repositories.map((r) => [String(r.id).toLowerCase(), r]));
  if (wanted && !known.has(wanted)) { view.missing_repo = clean(wanted, 100); return view; }
  const keep = (row) => !wanted || String(row.repository_id).toLowerCase() === wanted;

  for (const row of open.filter(keep)) {
    const raw = parse(row.data);
    if (!raw) continue;
    const job = shape(raw, row.repository_id);
    const since = time(job.stage_since);
    if (raw.base_wait && typeof raw.base_wait === 'object') {
      const fix = raw.base_wait.fix_issue;
      view.held.push({ ...job, held: { since: typeof raw.base_wait.since === 'string' ? clean(raw.base_wait.since, 40) : null, fix_issue: Number.isSafeInteger(fix) && fix > 0 ? fix : null } });
    } else if (WAITING_STAGES.has(raw.stage)) {
      view.waiting.push({ ...job, next: clean(nextCommand(job), 300) });
    } else {
      const agents = activeAgents(raw).sort();
      const last = Math.max(time(job.updated) ?? -Infinity, since ?? -Infinity);
      view.active.push({
        ...job,
        agents,
        last_activity: Number.isFinite(last) ? new Date(last).toISOString() : null,
        possibly_stuck: agents.length > 0 && Number.isFinite(last) && at - last > staleMinutes * 60_000,
      });
    }
  }

  if (all) {
    const perRepository = new Map();
    view.finished = [];
    for (const row of done.filter(keep)) {
      const raw = parse(row.data);
      if (!raw) continue;
      const job = shape(raw, row.repository_id);
      const when = time(job.finished ?? job.updated);
      if (when === null || at - when > RECENT_MS || when > at + 60_000) continue;
      const n = perRepository.get(job.repository) ?? 0;
      if (n >= DONE_PER_REPOSITORY) continue;
      perRepository.set(job.repository, n + 1);
      view.finished.push(job);
    }
  }

  const shown = new Set([...view.waiting, ...view.active, ...view.held, ...(view.finished ?? [])].map((j) => j.repository));
  if (wanted) shown.add(clean(known.get(wanted).id, 120));
  const bases = new Map();
  view.repositories = [...shown].sort().map((repository) => {
    const row = known.get(repository.toLowerCase());
    if (!bases.has(repository)) {
      let branch = null;
      try { branch = row ? readConfig(row.local_path) : null; } catch { branch = null; }
      bases.set(repository, typeof branch === 'string' && branch ? clean(branch, 100) : null);
    }
    return { repository, base_branch: bases.get(repository) };
  });

  const listed = [...view.waiting, ...view.active, ...view.held];
  view.totals = {
    jobs: listed.length,
    cost_usd: Math.round(listed.reduce((sum, j) => sum + (j.cost_usd ?? 0), 0) * 1e6) / 1e6,
    cost_unavailable: listed.filter((j) => j.cost_usd === null).length,
  };
  return view;
}

// --- text ----------------------------------------------------------------------------

const ESC = '\u001b';
const STYLES = { head: `${ESC}[1m`, mark: `${ESC}[1;33m` };
const RESET = `${ESC}[0m`;

const spanText = (ms) => (!Number.isFinite(ms) || ms < 60_000 ? '<1m' : formatDuration(ms));
const money = (job) => (job.cost_usd === null || job.cost_usd === undefined ? 'cost\u00a0n/a' : `$${job.cost_usd.toFixed(2)}`);
const issueText = (job) => (job.issue === undefined ? '' : `#${job.issue}`);
const words = (...parts) => parts.filter((p) => p !== '' && p !== undefined && p !== null).join('  ');

/** The one line that says the index cannot be read. */
export function unavailableLine(view) {
  const { reason, action } = view.index;
  return `status: the job index is not available (${clean(reason, 20)}): ${clean(action, 200)}`;
}

/**
 * The view as text. Without a terminal there is no control character but `\n`; with one every line fits `columns`
 * (cut with `…`, never wrapped) and, when `color` is on, headings and warnings are colored.
 */
export function renderText(view, { tty = false, color = false, columns = 80, now } = {}) {
  const at = Number.isFinite(now) ? now : (Date.parse(view?.generated_at) || Date.now());
  const lines = [];
  const add = (text, style) => lines.push({ text, style });
  if (!view?.index?.available) {
    add(unavailableLine(view ?? { index: {} }));
    return finish(lines, { tty, color, columns });
  }
  const bases = new Map((view.repositories ?? []).map((r) => [r.repository, r.base_branch]));
  const stageFor = (job) => (job.stage_since ? `in\u00a0stage\u00a0${spanText(at - Date.parse(job.stage_since))}` : '');
  const finished = view.finished ?? [];
  if (view.waiting.length + view.active.length + view.held.length + finished.length === 0) add('No jobs.');

  if (view.waiting.length) {
    add(`Waiting for you (${view.waiting.length})`, 'head');
    for (const j of view.waiting) {
      add(`  ${words(clean(j.repository, 120), clean(j.id, 120), issueText(j), clean(j.stage, 40), Number.isSafeInteger(j.pr) ? `PR\u00a0#${j.pr}` : '', stageFor(j))}`);
      if (j.note) add(`      note: ${clean(j.note, 300)}`);
      add(`      next: ${clean(j.next, 300)}`);
    }
  }
  if (view.active.length) {
    add(`In progress (${view.active.length})`, 'head');
    const groups = new Map();
    for (const j of view.active) groups.set(j.repository, [...(groups.get(j.repository) ?? []), j]);
    for (const [repository, jobs] of groups) {
      add(`  ${clean(repository, 120)} (base: ${bases.get(repository) ?? 'unknown'})`);
      for (const j of jobs) {
        const round = Number.isSafeInteger(j.round) ? `r${j.round}/${Number.isSafeInteger(j.max_rounds) ? j.max_rounds : '?'}` : '';
        const agents = (j.agents ?? []).map((a) => clean(a, 40)).join(', ');
        const last = j.last_activity ? `last\u00a0activity\u00a0${ago(j.last_activity, at).replace(/ /g, '\u00a0')}` : '';
        add(`    ${words(clean(j.id, 120), issueText(j), clean(j.stage, 40), round, stageFor(j), agents, last, money(j))}`);
        if (j.possibly_stuck) add(`      !! possibly stuck: no activity recorded for ${spanText(at - Date.parse(j.last_activity))}`, 'mark');
      }
    }
  }
  if (view.held.length) {
    add(`Held (${view.held.length})`, 'head');
    for (const j of view.held) {
      const branch = bases.get(j.repository) ?? 'the base branch';
      const fix = j.held?.fix_issue ? `waiting for #${j.held.fix_issue}` : 'no fix issue yet';
      const since = j.held?.since ? `since\u00a0${(ago(j.held.since, at) || clean(j.held.since, 40)).replace(/ /g, '\u00a0')}` : '';
      add(`  ${words(clean(j.repository, 120), clean(j.id, 120), issueText(j), `${clean(branch, 100)} is broken: ${fix}`, since)}`);
    }
  }
  if (view.finished) {
    add(`Recently finished (${finished.length})`, 'head');
    for (const j of finished) {
      const when = j.finished ?? j.updated;
      add(`  ${words(clean(j.repository, 120), clean(j.id, 120), issueText(j), clean(j.stage, 40), when ? ago(when, at) : '', money(j))}`);
    }
  }

  const slot = view.checks ?? { state: 'off' };
  const holder = slot.holder
    ? ` by ${[slot.holder.repository ? clean(slot.holder.repository, 120) : 'another repository', slot.holder.job ? clean(slot.holder.job, 120) : '', slot.holder.kind ? `(${clean(slot.holder.kind, 10)})` : ''].filter(Boolean).join(' ')}${slot.holder.started ? ` since ${ago(slot.holder.started, at) || clean(slot.holder.started, 40)}` : ''}`
    : '';
  add('');
  add(`Checks slot: ${slot.state === 'free' ? 'free' : slot.state === 'off' ? 'off' : `${slot.state}${holder}`}`);
  const t = view.totals;
  add(`${t.jobs} job${t.jobs === 1 ? '' : 's'} not finished, $${t.cost_usd.toFixed(2)} known cost${t.cost_unavailable ? `, ${t.cost_unavailable} without a cost` : ''}`);
  return finish(lines, { tty, color, columns });
}

function finish(lines, { tty, color, columns }) {
  const limit = Math.max(10, Number.isFinite(columns) ? Math.floor(columns) : 80);
  const out = [];
  for (const { text, style } of lines) {
    const line = text.replace(CONTROL, ' ').replace(/\s+$/, '');
    // With a terminal a long line is broken at spaces (the next command stays whole), never cut or left to wrap by itself.
    // label and value joined by a no-break space (U+00A0) stay on one row; they turn into plain spaces here
    const pieces = (tty ? wrapLine(line, limit) : [line]).map((piece) => piece.replace(/\u00a0/g, ' '));
    pieces.forEach((piece, n) => {
      if (!color || !piece) return out.push(piece);
      if (style === 'head' && n === 0) return out.push(`${STYLES.head}${piece}${RESET}`);
      if (style === 'mark') return out.push(piece.replace('!!', `${STYLES.mark}!!${RESET}`));
      return out.push(piece);
    });
  }
  return `${out.join('\n')}\n`;
}

// --- watch ---------------------------------------------------------------------------

const ALT_ON = `${ESC}[?1049h${ESC}[?25l`;
const ALT_OFF = `${ESC}[?25h${ESC}[?1049l`;
const HOME = `${ESC}[H`;
const EOL = `${ESC}[K`;
const EOS = `${ESC}[J`;

/**
 * `--watch`: redraws the view from the top of the screen every two seconds until SIGINT, SIGTERM or SIGHUP, then restores
 * the terminal and resolves 0. An index that cannot be read shows as one line in that frame; the next refresh tries again.
 * `io` injects `stdout`, `setInterval`, `clearInterval`, `onSignal(signal, handler) -> off`, `read(options)` and `env`.
 */
export function watch(options, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const every = io.setInterval ?? setInterval;
  const stop = io.clearInterval ?? clearInterval;
  const onSignal = io.onSignal ?? ((signal, handler) => { process.on(signal, handler); return () => process.off(signal, handler); });
  const read = io.read ?? ((o) => readStatus({ env: io.env ?? process.env, ...o }));
  const color = Boolean(stdout.isTTY) && !(io.env ?? process.env).NO_COLOR;
  const write = (text) => { try { stdout.write(text); } catch { /* a closed terminal ends the watch by its signal */ } };

  const frame = () => {
    let text;
    try {
      const view = read({ all: options.all, repo: options.repo, staleMinutes: options.staleMinutes });
      text = view.missing_repo
        ? `status: repository ${view.missing_repo} is not in the index\n`
        : renderText(view, { tty: true, color, columns: stdout.columns });
    } catch (err) {
      text = `status: could not read the jobs (${clean(err?.message, 120)})\n`;
    }
    let rows = text.replace(/\n$/, '').split('\n');
    if (Number.isInteger(stdout.rows) && stdout.rows > 2 && rows.length >= stdout.rows) {
      const hidden = rows.length - (stdout.rows - 2);
      rows = [...rows.slice(0, stdout.rows - 2), `… ${hidden} more lines`];
    }
    write(`${HOME}${rows.map((r) => `${r}${EOL}`).join('\n')}\n${EOS}`);
  };

  return new Promise((resolve) => {
    let done = false;
    const offs = [];
    let timer = null;
    const finishWatch = () => {
      if (done) return;
      done = true;
      if (timer !== null) stop(timer);
      for (const off of offs) { try { if (typeof off === 'function') off(); } catch { /* already gone */ } }
      write(ALT_OFF);
      resolve(0);
    };
    write(ALT_ON);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) offs.push(onSignal(signal, finishWatch));
    frame();
    timer = every(() => { if (!done) frame(); }, WATCH_MS);
  });
}

// --- main ----------------------------------------------------------------------------

/** Runs the command; resolves the exit code. `io` injects `env`, `stdout`, `stderr`, `now`, `readConfig`. */
export function main(argv, io = {}) {
  const options = parseArgs(argv);
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const tty = Boolean(stdout.isTTY);
  // `status --all | head -3`: the reader closed the pipe; that is not an error of ours.
  if (stdout === process.stdout) stdout.on('error', (err) => { if (err?.code === 'EPIPE') process.exit(0); });
  if (options.watch) {
    if (!tty) throw new Usage(`--watch needs a terminal on stdout (${USAGE})`);
    const first = readStatus({ env, now: io.now, repo: options.repo, readConfig: io.readConfig });
    if (first.missing_repo) { stderr.write(`status: repository ${first.missing_repo} is not in the index\n`); return 1; }
    return watch(options, { stdout, env, ...(io.watch ?? {}), read: (o) => readStatus({ env, now: io.now, readConfig: io.readConfig, ...o }) });
  }
  const view = readStatus({ env, now: io.now, all: options.all, repo: options.repo, staleMinutes: options.staleMinutes, readConfig: io.readConfig });
  if (view.missing_repo) { stderr.write(`status: repository ${view.missing_repo} is not in the index\n`); return 1; }
  if (options.json) {
    stdout.write(`${JSON.stringify(view)}\n`);
    return view.index.available ? 0 : 1;
  }
  if (!view.index.available) { stderr.write(`${unavailableLine(view)}\n`); return 1; }
  stdout.write(renderText(view, { tty, color: tty && !env.NO_COLOR, columns: stdout.columns }));
  return 0;
}

if (isMain(import.meta.url)) runCli(main);
