// `eminzo doctor` as text, with the installer's identity (tui/theme.js and the boxes of tui/render.js): a header with the version, a
// rule, one titled box per section, and a closing line with the counts. Pure: `renderDoctor` takes the results and returns a
// string, never wider than `cols`, with no escape codes unless `color` is true.
import { box, clean, padEnd, visible, wrap } from './tui/render.js';
import { makeTheme } from './tui/theme.js';

export const SECTIONS = [
  { id: 'environment', title: 'Environment' },
  { id: 'runtimes', title: 'Runtimes' },
  { id: 'install', title: 'Install' },
  { id: 'tools', title: 'Tools' },
  { id: 'capabilities', title: 'Capabilities' },
  { id: 'repository', title: 'Repository' },
];
const MAX_WIDTH = 100;
const LABEL = 24;
const GLYPH = { ok: '✓', warn: '!', error: '✗', info: '·' };

/** `{ ok, warn, error, info }` counts of a report. */
export const summarize = (report) => Object.fromEntries(['ok', 'warn', 'error', 'info'].map((s) => [s, report.filter((c) => c.status === s).length]));

/** `12 ok · 1 warning · 0 errors` (info is added only when there is some). */
export function summaryLine(counts) {
  const noun = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return [`${counts.ok} ok`, noun(counts.warn, 'warning', 'warnings'), noun(counts.error, 'error', 'errors'), ...(counts.info ? [`${counts.info} info`] : [])].join(' · ');
}

/**
 * `home` (optional) is shortened to `~` in what is shown.
 * @param {{ results: { id: string, detail: string }[], report: { id: string, status: string, group: string, label: string, fix: string | null }[],
 *   version: string, cols?: number, color?: boolean, truecolor?: boolean }} input
 */
export function renderDoctor({ results, report, version, cols = 80, color = false, truecolor = false, home = null }) {
  const th = makeTheme({ color, truecolor });
  const width = Math.max(40, Math.min(cols, MAX_WIDTH));
  const inner = width - 4;
  const detailOf = new Map(results.map((r) => [r.id, r.detail]));
  // The person's home folder reads as ~, so a long path does not fill the box.
  const short = (text) => (home ? text.split(`${home}/`).join('~/') : text);
  const paint = { ok: th.ok, warn: th.warn, error: th.bad, info: th.muted };

  const head = `${th.brand(th.bold('eminzo'))} ${th.muted('/')} doctor`;
  const ver = th.muted(`v${clean(version)}`);
  const lines = [head + ' '.repeat(Math.max(1, width - visible(head) - visible(ver))) + ver, th.border('─'.repeat(width))];

  for (const section of SECTIONS) {
    // path_bin is the `path` check under its earlier id: it is in the report and the JSON, drawn once.
    const items = report.filter((c) => c.group === section.id && c.id !== 'path_bin');
    if (!items.length) continue;
    const body = [];
    for (const c of items) {
      // A fix is shown on its own line, so the "; run: <command>" a detail carries is not repeated.
      const detail = c.fix && c.status !== 'ok' ? short(clean(detailOf.get(c.id))).replace(/;?\s*run: .*$/, '') : short(clean(detailOf.get(c.id)));
      const room = Math.max(16, inner - 2 - LABEL);
      const text = wrap(detail || '-', room);
      body.push(`${paint[c.status](GLYPH[c.status])} ${padEnd(th.bold(clean(c.label)), LABEL)}${text[0]}`);
      for (const more of text.slice(1)) body.push(`${' '.repeat(2 + LABEL)}${more}`);
      if (c.fix && c.status !== 'ok') for (const fix of wrap(`→ ${short(clean(c.fix))}`, room)) body.push(`${' '.repeat(2 + LABEL)}${th.brand(fix)}`);
    }
    lines.push('', ...box(section.title, body, width, th));
  }
  const counts = summarize(report);
  lines.push('', th.border('─'.repeat(width)));
  const closing = summaryLine(counts);
  lines.push(counts.error ? th.bad(closing) : counts.warn ? th.warn(closing) : th.ok(closing));
  return lines.join('\n');
}
