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
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { activeAgents, costAvailable } from '../activity.js';
import { checksLockPath } from './checks-lock.js';
import { indexPath } from './index-db.js';
import { readIndex } from './index-read.js';
import { DONE_PER_REPOSITORY, publicJob, slotState } from './product-view.js';
import { clean, displayWidth, renderStatus, unavailableLine, watchFooter } from './status-render.js';
import { Usage, baseRef, engineVersion, isMain, runCli } from './util.js';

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

export { clean, displayWidth, unavailableLine };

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

/**
 * The view as text, in the identity of the installer (see status-render.js). Without a terminal there is no escape sequence;
 * `columns` defaults to 100 (80 on a terminal that does not say); `color`/`truecolor` paint it.
 */
export function renderText(view, { tty = false, columns, ...rest } = {}) {
  return renderStatus(view ?? { index: {} }, { columns: Number.isFinite(columns) && columns > 0 ? columns : tty ? 80 : 100, ...rest });
}

// --- watch ---------------------------------------------------------------------------

const ESC = '\u001b';
const ALT_ON = `${ESC}[?1049h${ESC}[?25l`;
const ALT_OFF = `${ESC}[?25h${ESC}[?1049l`;
const HOME = `${ESC}[H`;
const EOL = `${ESC}[K`;
const EOS = `${ESC}[J`;

const truecolorOf = (env) => /truecolor|24bit/i.test(env?.COLORTERM ?? '');

/** What the renderer needs besides the view: the version, the home folder and the index file, for the header and the context line. */
function renderContext(env, options = {}) {
  let file = null;
  try { file = indexPath(env); } catch { file = null; }
  return { version: engineVersion(env), home: env.HOME || env.USERPROFILE || homedir(), indexFile: file, repo: options.repo ?? null, all: Boolean(options.all) };
}

/**
 * `--watch`: redraws the view from the top of the screen every two seconds until `q`, Ctrl+C, SIGINT, SIGTERM or SIGHUP, then restores
 * the terminal (cursor, alternate screen, raw mode) and resolves 0. Each line is cleared to its end and the rest of the screen below
 * the frame is cleared, so nothing flickers. An index that cannot be read shows as a box in that frame; the next refresh tries again.
 * `io` injects `stdout`, `stdin`, `setInterval`, `clearInterval`, `onSignal(signal, handler) -> off`, `onExit(handler) -> off`, `read(options)`, `render` (the
 * renderer's context) and `env`.
 */
export function watch(options, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stdin = io.stdin ?? (stdout === process.stdout ? process.stdin : null);
  const env = io.env ?? process.env;
  const every = io.setInterval ?? setInterval;
  const stop = io.clearInterval ?? clearInterval;
  const onSignal = io.onSignal ?? ((signal, handler) => { process.on(signal, handler); return () => process.off(signal, handler); });
  const onExit = io.onExit ?? ((handler) => { process.once('exit', handler); return () => process.off('exit', handler); });
  const read = io.read ?? ((o) => readStatus({ env, ...o }));
  const color = Boolean(stdout.isTTY) && !env.NO_COLOR;
  const truecolor = truecolorOf(env);
  const context = io.render ?? renderContext(env, options);
  const write = (text) => { try { stdout.write(text); } catch { /* a closed terminal ends the watch by its signal */ } };

  const frame = () => {
    const columns = Number.isFinite(stdout.columns) ? stdout.columns : 80;
    let text;
    try {
      const view = read({ all: options.all, repo: options.repo, staleMinutes: options.staleMinutes });
      text = view.missing_repo
        ? `status: repository ${view.missing_repo} is not in the index\n`
        : renderText(view, { tty: true, color, truecolor, columns, ...context });
    } catch (err) {
      text = `status: could not read the jobs (${clean(err?.message, 120)})\n`;
    }
    let rows = text.replace(/\n$/, '').split('\n');
    // The footer and a blank row above it always fit: the body gives up the rest, with a note of what it hid.
    if (Number.isInteger(stdout.rows) && stdout.rows > 4 && rows.length > stdout.rows - 3) {
      const hidden = rows.length - (stdout.rows - 4);
      rows = [...rows.slice(0, stdout.rows - 4), `… ${hidden} more lines`];
    }
    rows.push('', watchFooter({ color, truecolor, columns, seconds: WATCH_MS / 1000 }));
    write(`${HOME}${rows.map((r) => `${r}${EOL}`).join('\n')}\n${EOS}`);
  };

  return new Promise((resolve) => {
    let done = false;
    const offs = [];
    let timer = null;
    // A process.exit() (a closed pipe, say) skips the signals: this restores the terminal synchronously, once.
    const restore = () => {
      write(ALT_OFF);
      if (stdin && stdin.isTTY && typeof stdin.setRawMode === 'function') { try { stdin.setRawMode(false); } catch { /* already gone */ } }
    };
    const offExit = onExit(() => { if (!done) { done = true; restore(); } });
    const finishWatch = () => {
      if (done) return;
      done = true;
      if (typeof offExit === 'function') offExit();
      if (timer !== null) stop(timer);
      for (const off of offs) { try { if (typeof off === 'function') off(); } catch { /* already gone */ } }
      write(ALT_OFF);
      resolve(0);
    };
    write(ALT_ON);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) offs.push(onSignal(signal, finishWatch));
    // In raw mode Ctrl+C is a key, not a signal: it is read here with `q`. Raw mode is always given back.
    if (stdin && stdin.isTTY && typeof stdin.setRawMode === 'function') {
      const onKey = (chunk) => { if (/^[qQ\u0003]/.test(String(chunk))) finishWatch(); };
      try {
        stdin.setRawMode(true);
        stdin.resume?.();
        stdin.on('data', onKey);
        offs.push(() => { stdin.off('data', onKey); stdin.setRawMode(false); stdin.pause?.(); });
      } catch { /* no keyboard: the signals still end the watch */ }
    }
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
  // On a terminal its width; otherwise $COLUMNS, or 100.
  const columns = tty ? stdout.columns : Number.parseInt(env.COLUMNS, 10);
  stdout.write(renderText(view, { tty, color: tty && !env.NO_COLOR, truecolor: truecolorOf(env), columns, ...renderContext(env, options) }));
  return 0;
}

if (isMain(import.meta.url)) runCli(main);
