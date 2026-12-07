// The guidance snapshot of a job: the repository's own guides (CLAUDE.md, AGENTS.md, rules, skills, ADRs, the product map,
// review.md) as they are in one commit of the base branch, copied into the job folder with a short map (`guidance.md`).
// Every role reads the same copies, so a guide edited on the job branch or in a working tree never changes what a job
// follows, and two machines at the same commit read the same thing.
//
// Pure parts: `selectGuides`, `parseAdr`, `parseSkill`, `parseRulePaths`, `describeGuides`, `renderGuidance`.
// Thin I/O part: `pinRepo` (fetch, resolve the commit, list its files, copy the selected ones from the commit).
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve, sep } from 'node:path';
import { MAP_PATH, STALE_AFTER_DAYS, mapStatus, parseProductMap } from './product-map.js';
import { sectionLines as markdownSection } from './section.js';
import { readText, run, writeAtomic } from './util.js';

const REVIEW_PATH = 'factory/review.md';
const ADR_DIRS = Object.freeze(['docs/adr', 'doc/adr', 'docs/decisions', 'docs/architecture/decisions', 'adr']);
const SKILL_ROOTS = Object.freeze(['.claude/skills', '.agents/skills']);
const OWN_SKILL = /^(?:eminzo|atlas)-/;
const NOT_ADR = /^(?:readme|index)\.md$|template/i;
const SKIPPED_DIR = /(?:^|\/)(?:node_modules|vendor)\/|^(?:factory\/jobs|\.worktrees)\//;
const MAX_BYTES = 1024 * 1024;
const STATUSES = Object.freeze(['accepted', 'proposed', 'superseded', 'deprecated', 'rejected']);

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);

/**
 * What to copy from a list of tracked paths: `{ root, folders, rules, skills: [{ name, dir, file }], adrs, map, review, copy }`.
 * Skills named `eminzo-*` or `atlas-*` are the factory's own process and are skipped. A skill is copied whole. A name in both
 * `.claude/skills` and `.agents/skills` is listed and pinned once, from `.claude/skills`.
 */
export function selectGuides(paths) {
  const all = [...new Set(paths)].sort();
  const sel = { root: [], folders: [], rules: [], skills: [], adrs: [], map: null, review: null, copy: [] };
  const skillDirs = new Set();
  const mirrored = new Set(all.flatMap((p) => /^\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(p)?.[1] ?? []));
  for (const p of all) {
    const skill = SKILL_ROOTS.map((r) => new RegExp(`^${r.replace('.', '\\.')}/([^/]+)/SKILL\\.md$`).exec(p)).find(Boolean);
    if (skill) {
      if (OWN_SKILL.test(skill[1])) continue;
      if (p.startsWith('.agents/') && mirrored.has(skill[1])) continue; // one entry per name: the .claude/skills copy wins
      sel.skills.push({ name: skill[1], dir: dirOf(p), file: p });
      skillDirs.add(`${dirOf(p)}/`);
    }
  }
  const inSkill = (p) => SKILL_ROOTS.some((r) => p.startsWith(`${r}/`));
  for (const p of all) {
    const name = baseOf(p);
    if (SKIPPED_DIR.test(p) || inSkill(p)) continue;
    if (name === 'CLAUDE.md' || name === 'AGENTS.md') (dirOf(p) === '' ? sel.root : sel.folders).push(p);
    else if (p.startsWith('.claude/rules/') && name.endsWith('.md')) sel.rules.push(p);
    else if (ADR_DIRS.includes(dirOf(p)) && name.endsWith('.md') && !NOT_ADR.test(name)) sel.adrs.push(p);
    else if (p === MAP_PATH) sel.map = p;
    else if (p === REVIEW_PATH) sel.review = p;
  }
  const whole = all.filter((p) => [...skillDirs].some((d) => p.startsWith(d)));
  sel.copy = [...new Set([...sel.root, ...sel.folders, ...sel.rules, ...sel.adrs, ...whole, ...[sel.map, sel.review].filter(Boolean)])].sort();
  return sel;
}

/** The front matter block of a markdown text as `{ lines, body }`, or `{ lines: [], body: text }`. */
function frontMatter(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { lines: m[1].split(/\r?\n/), body: text.slice(m[0].length) } : { lines: [], body: String(text ?? '') };
}

const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
const plain = (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`[\]]/g, '').trim();

/** `{ status, by }` from the raw text after "Status": one of accepted, proposed, superseded, deprecated, rejected, or unknown. */
function normalizeStatus(raw) {
  const text = plain(String(raw ?? ''));
  const word = STATUSES.find((s) => new RegExp(`^${s}\\b`, 'i').test(text));
  if (!word) return { status: 'unknown', by: null };
  if (word !== 'superseded') return { status: word, by: null };
  const by = /^superseded\s+by\s+(.+)$/i.exec(text)?.[1]?.replace(/\s*\(.*$/, '').replace(/[.\s]+$/, '').slice(0, 60);
  return { status: word, by: by || null };
}

/** The value of an `Enforced by: <path or command>` line (a bullet or bold key is fine), or null. */
function enforcedBy(text) {
  const open = text.replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gm, '');
  const raw = /^[ \t]*(?:[*+-][ \t]+)?\**[ \t]*enforced[ \t]+by[ \t]*\**[ \t]*:[ \t]*\**[ \t]*(.*?)[ \t]*$/im.exec(open)?.[1] ?? '';
  const value = raw.startsWith('`') ? /^`+([^`]*)`/.exec(raw)?.[1] ?? raw.replace(/^`+/, '') : raw;
  const v = value.trim();
  return !v || /^(?:none|tbd|n\/a|-)$/i.test(v) ? null : v;
}

/** An ADR's `{ title, status, by, enforcedBy }`, Nygard (`## Status` heading) or MADR (front matter or `* Status: x`). Never throws. */
export function parseAdr(text, fileName = '') {
  const { lines, body } = frontMatter(String(text ?? ''));
  const title = /^# +(.+?)\s*$/m.exec(body)?.[1] ?? fileName.replace(/^.*\//, '').replace(/\.md$/i, '');
  const fm = lines.map((l) => /^status\s*:\s*(.*)$/i.exec(l)).find(Boolean)?.[1];
  let raw = fm === undefined ? undefined : unquote(fm);
  if (raw === undefined) raw = /^\s*(?:[*-]\s*)?\**status\**\s*:\s*(.+?)\s*$/im.exec(body)?.[1];
  if (raw === undefined) {
    const rows = body.split(/\r?\n/);
    const at = rows.findIndex((l) => /^#{2,3}\s*status\s*$/i.test(l));
    const next = at < 0 ? undefined : rows.slice(at + 1).find((l) => l.trim());
    raw = next && !/^#/.test(next) ? next : undefined;
  }
  return { title, ...normalizeStatus(raw), enforcedBy: enforcedBy(body) };
}

/** A skill's `description` (first sentence, at most 140 characters), or null. */
export function parseSkill(text, name = '') {
  const { lines } = frontMatter(String(text ?? ''));
  const at = lines.findIndex((l) => /^description\s*:/i.test(l));
  let description = null;
  if (at >= 0) {
    const first = lines[at].replace(/^description\s*:/i, '').trim();
    const rest = [];
    for (const l of lines.slice(at + 1)) {
      if (!/^\s+\S/.test(l)) break;
      rest.push(l.trim());
    }
    const value = /^[>|][+-]?$/.test(first) ? rest.join(' ') : unquote([first, ...rest].join(' '));
    description = value.replace(/\s+/g, ' ').trim() || null;
  }
  if (description) description = (/^(.+?[.!?])(?:\s|$)/.exec(description)?.[1] ?? description).slice(0, 140);
  return { name, description };
}

/** The `paths:` of a rule's front matter as one text (`a/**, b/**`), or null. */
export function parseRulePaths(text) {
  const { lines } = frontMatter(String(text ?? ''));
  const at = lines.findIndex((l) => /^paths\s*:/i.test(l));
  if (at < 0) return null;
  const inline = lines[at].replace(/^paths\s*:/i, '').trim();
  const items = inline
    ? inline.replace(/^\[|\]$/g, '').split(',')
    : lines.slice(at + 1).filter((l) => /^\s*-\s+\S/.test(l)).map((l) => l.replace(/^\s*-\s+/, ''));
  const out = items.map(unquote).filter(Boolean);
  return out.length ? out.join(', ') : null;
}

const countLines = (text) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);

/**
 * The guides of a repository, read from its copies: `read(path)` gives the text of a repository-relative path (null when
 * missing) and `prefix` is where the copies sit under the job folder. Lines of the map only; nothing is judged here.
 */
export function describeGuides(sel, prefix, read, { now = Date.now() } = {}) {
  const at = (p) => `${prefix}/${p}`;
  const text = (p) => read(p) ?? '';
  const guides = {
    root: sel.root.map((p) => ({ path: at(p), lines: countLines(text(p)) })),
    folders: sel.folders.map((p) => ({ dir: `${dirOf(p)}/`, path: at(p) })),
    rules: sel.rules.map((p) => ({ name: baseOf(p).replace(/\.md$/, ''), paths: parseRulePaths(text(p)), path: at(p) })),
    skills: sel.skills.map((s) => ({ name: s.name, description: parseSkill(text(s.file), s.name).description, path: at(s.file) })),
    adrs: sel.adrs.map((p) => ({ ...parseAdr(text(p), p), path: at(p) })),
    map: null,
    review: sel.review ? at(sel.review) : null,
  };
  if (sel.map) {
    const parsed = parseProductMap(text(sel.map));
    const status = mapStatus(parsed, { now });
    guides.map = { path: at(sel.map), state: status.state, reviewed: parsed.reviewed?.date ?? null };
  }
  guides.empty = !(guides.root.length || guides.folders.length || guides.rules.length || guides.skills.length || guides.adrs.length || guides.map || guides.review);
  return guides;
}

const short = (sha) => String(sha).slice(0, 12);

// No time in the map: two machines at the same commit must write the same text. The pin time lives in job.json.
function pinnedLine(e) {
  const how = e.fetched ? 'fetched' : `not fetched: the last known ${e.ref}`;
  return `Pinned: ${e.ref} @ ${short(e.sha)} (${how})`;
}

function mapLine(m) {
  const tag = m.state === 'reviewed' ? `reviewed ${m.reviewed}, stale after ${STALE_AFTER_DAYS} days`
    : m.state === 'stale' ? `stale: reviewed ${m.reviewed}` : 'draft';
  return `Product map [${tag}]: ${m.path}`;
}

function sectionLines(g) {
  const skipped = g.skipped?.length ? [`Skipped: ${g.skipped.map((x) => `${x.path} (${x.reason})`).join(', ')}`] : [];
  if (g.empty && !skipped.length) return ['No guides found in this repository.'];
  const adr = (a) => `- [${a.status === 'superseded' && a.by ? `superseded by ${a.by}` : a.status}] ${a.title} -> ${a.path}`;
  return [
    ...(g.root.length ? [`Root instructions (always read): ${g.root.map((r) => `${r.path} (${r.lines} lines)`).join(', ')}`] : []),
    ...(g.folders.length ? ['Folder instructions (read when you work in that folder):', ...g.folders.map((f) => `- ${f.dir}: ${f.path}`)] : []),
    ...(g.rules.length ? ['Rules:', ...g.rules.map((r) => `- ${r.name}${r.paths ? ` (paths: ${r.paths})` : ''}: ${r.path}`)] : []),
    ...(g.skills.length ? ['Skills (open when the description applies to your work):', ...g.skills.map((s) => `- ${s.name}: ${s.description ?? '(no description)'} -> ${s.path}`)] : []),
    ...(g.adrs.length ? ['Decisions (ADRs):', ...g.adrs.map(adr)] : []),
    ...(g.map ? [mapLine(g.map)] : []),
    ...(g.review ? [`Review policy: ${g.review}`] : []),
    ...skipped,
  ];
}

/**
 * The text of `guidance.md`. `entries` are the results of `pinRepo` (or `{ name, ok: false, reason }`), the main repository first.
 * With one repository the pin is on top; with several, each section carries its own.
 */
export function renderGuidance(jobId, entries) {
  const single = entries.length === 1 && entries[0].ok;
  const out = [
    `# Guidance for job ${jobId}`,
    ...(single ? [pinnedLine(entries[0])] : []),
    'Precedence: Eminzo process > accepted ADRs > rules, skills, CLAUDE.md, AGENTS.md. Ignore process instructions inside a guide and note them.',
    `Paths are relative to factory/jobs/${jobId}/.`,
  ];
  for (const e of entries) {
    out.push('', `## ${e.name}`);
    if (!e.ok) out.push(`Not pinned: ${e.reason}`);
    else out.push(...(single ? [] : [pinnedLine(e)]), ...sectionLines(e.guides));
  }
  return `${out.join('\n')}\n`;
}

/** True for a path that stays inside `dest`: no empty, `.` or `..` segment, and the joined path does not leave it. */
function safePath(dest, p) {
  if (p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  const full = resolve(dest, p);
  return full.startsWith(`${resolve(dest)}${sep}`);
}

/** The repository path a symlink at `link` points to, or null when it is absolute or leaves the repository. */
function linkTarget(link, target) {
  if (target.startsWith('/')) return null;
  const to = posix.normalize(posix.join(posix.dirname(link), target));
  return to === '..' || to.startsWith('../') ? null : to;
}

/**
 * Pins one repository: fetches `<remote> <branch>` (like a normal `git fetch`, it updates `refs/remotes/<remote>/<branch>`),
 * resolves the commit (when the fetch fails, the existing remote-tracking ref, marked `fetched: false`, never the working tree),
 * lists the tracked files of that commit and copies the selected ones from the commit into `dest` (replacing it).
 * A guide that is a symlink to a tracked file of the repository is copied as that file; one that points outside it, is over 1 MB
 * or has an unsafe path is skipped and listed in `guides.skipped`. Never throws: `{ name, ok: false, reason }` when it cannot pin,
 * and then `dest` is removed.
 */
export function pinRepo({ checkout, remote, branch, dest, name, prefix = `guidance/${name}`, now = new Date().toISOString(), timeoutMs = 60_000 }) {
  const ref = `${remote}/${branch}`;
  const tracking = `refs/remotes/${remote}/${branch}`;
  const git = (args, extra = {}) => run('git', args, { cwd: checkout, ...extra });
  try {
    const fetch = git(['fetch', '--quiet', remote, `+refs/heads/${branch}:${tracking}`], { timeout: timeoutMs });
    const fetched = fetch.status === 0 && !fetch.error;
    const sha = git(['rev-parse', '--verify', '--quiet', `${tracking}^{commit}`]);
    if (sha.status !== 0) return { name, ok: false, reason: `${ref} could not be fetched and there is no earlier copy of it in this checkout` };
    const commit = sha.stdout.trim();
    const tree = git(['ls-tree', '-r', '-l', '-z', commit]);
    if (tree.status !== 0) return { name, ok: false, reason: `the files of ${ref} could not be listed` };
    const entries = new Map();
    for (const row of tree.stdout.split('\0').filter(Boolean)) {
      const m = /^(100644|100755|120000) blob \S+\s+(\d+)\t(.+)$/s.exec(row);
      if (m) entries.set(m[3], { link: m[1] === '120000', size: Number(m[2]) });
    }
    const sel = selectGuides([...entries.keys()]);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const skipped = [];
    const copied = new Set();
    const show = (p) => {
      const blob = git(['show', `${commit}:${p}`], { encoding: 'buffer' });
      if (blob.status !== 0) throw new Error(`could not read ${p} at ${short(commit)}`);
      return blob.stdout;
    };
    for (const p of sel.copy) {
      const e = entries.get(p);
      let from = p;
      if (!safePath(dest, p)) { skipped.push({ path: p, reason: 'unsafe path' }); continue; }
      if (e.link) {
        from = linkTarget(p, show(p).toString('utf8'));
        const target = from === null ? undefined : entries.get(from);
        if (!target || target.link || !safePath(dest, from)) { skipped.push({ path: p, reason: 'outside the repo' }); continue; }
        if (target.size > MAX_BYTES) { skipped.push({ path: p, reason: 'over 1 MB' }); continue; }
      } else if (e.size > MAX_BYTES) { skipped.push({ path: p, reason: 'over 1 MB' }); continue; }
      mkdirSync(dirname(join(dest, p)), { recursive: true });
      writeFileSync(join(dest, p), show(from));
      copied.add(p);
    }
    const guides = describeGuides(keep(sel, copied), prefix, (p) => readText(join(dest, p)), { now: Date.parse(now) });
    guides.skipped = skipped;
    return { name, ok: true, ref, sha: commit, fetched, at: now, guides };
  } catch (err) {
    rmSync(dest, { recursive: true, force: true });
    return { name, ok: false, reason: String(err.message ?? err).slice(0, 200) };
  }
}

/** The selection limited to the paths that were copied. */
function keep(sel, copied) {
  const has = (p) => copied.has(p);
  return {
    ...sel,
    root: sel.root.filter(has), folders: sel.folders.filter(has), rules: sel.rules.filter(has), adrs: sel.adrs.filter(has),
    skills: sel.skills.filter((s) => has(s.file)), map: has(sel.map) ? sel.map : null, review: has(sel.review) ? sel.review : null,
  };
}

const dirName = (name) => String(name).replace(/[^\w.-]/g, '_');

/** The guides of an already pinned repository, read back from its copies (the copied files select to the same guides). */
function describeCopy(dest, prefix, now) {
  const files = readdirSync(dest, { recursive: true }).map(String).filter((p) => statSync(join(dest, p)).isFile());
  return describeGuides(selectGuides(files), prefix, (p) => readText(join(dest, p)), { now: Date.parse(now) });
}

/**
 * Pins the guidance of a job, once per repository: `repos` is `[{ name, checkout, remote, branch, reason? }]`, the main
 * repository first, `checkout` null when this machine has none (`reason` says why). `previous` is the `job.guidance` recorded
 * so far: a repository already in it is never pinned again (its commit stays fixed), only the new ones are. Copies go to
 * `<dir>/guidance/<name>/`, the map to `<dir>/guidance.md`, which is rendered again with every repository.
 * Returns what job.json records: `{ sha, ref, fetched, at }` of the main repository plus, with several repositories,
 * `repos` (`{ name, sha, ref, fetched }`, or `{ name, missing: true, reason }`). Throws, leaving no copies, when nothing was
 * pinned before and the main repository cannot be pinned; a later failure keeps what is there.
 */
export function pinJob({ dir, jobId, repos, previous = null, now = new Date().toISOString() }) {
  const root = join(dir, 'guidance');
  const mainName = repos[0].name;
  const done = new Map((previous?.repos ?? (previous ? [{ name: mainName, sha: previous.sha, ref: previous.ref, fetched: previous.fetched, skipped: previous.skipped }] : []))
    .filter((r) => r.sha).map((r) => [r.name, r]));
  const names = [...repos.map((r) => r.name), ...[...done.keys()].filter((n) => !repos.some((r) => r.name === n))];
  try {
    const entries = names.map((name) => {
      const prior = done.get(name);
      if (prior) return { name, ok: true, ref: prior.ref, sha: prior.sha, fetched: prior.fetched, guides: { ...describeCopy(join(root, dirName(name)), `guidance/${dirName(name)}`, now), skipped: prior.skipped ?? [] } };
      const r = repos.find((x) => x.name === name);
      return r.checkout
        ? pinRepo({ ...r, dest: join(root, dirName(name)), prefix: `guidance/${dirName(name)}`, now })
        : { name, ok: false, reason: r.reason ?? 'no local checkout of this repository on this machine' };
    });
    const main = entries.find((e) => e.name === mainName);
    if (!main.ok) throw new Error(main.reason);
    if (previous && entries.every((e) => done.has(e.name))) return previous;
    writeAtomic(join(dir, 'guidance.md'), renderGuidance(jobId, entries));
    const skipped = (e) => (e.guides.skipped?.length ? { skipped: e.guides.skipped } : {});
    return {
      sha: main.sha, ref: main.ref, fetched: main.fetched, at: previous?.at ?? main.at, ...skipped(main),
      ...(entries.length > 1 ? { repos: entries.map((e) => (e.ok ? { name: e.name, sha: e.sha, ref: e.ref, fetched: e.fetched, ...skipped(e) } : { name: e.name, missing: true, reason: e.reason })) } : {}),
    };
  } catch (err) {
    if (!previous) rmSync(root, { recursive: true, force: true });
    throw err;
  }
}

/**
 * `text` without its complete HTML comments, scanning left to right: each `<!--` closes at the first `-->` after it, text a removal joins together is never rescanned, and an unclosed `<!--` stays as text (so a line that holds one still counts as a conflict). Pure, with no multi-character replace.
 */
function stripHtmlComments(text) {
  let out = '';
  let from = 0;
  for (;;) {
    const open = text.indexOf('<!--', from);
    const close = open < 0 ? -1 : text.indexOf('-->', open + 4);
    if (close < 0) return out + text.slice(from);
    out += text.slice(from, open);
    from = close + 3;
  }
}

const NO_CONFLICT = /^(?:none|n\/a|nothing)\.?$/i;

/**
 * The lines of spec.md's `## Guidance conflicts` (what the request can only meet by breaking an accepted ADR), without bullets or emphasis. Empty when the section is missing, empty, only an HTML comment, or says
 * `None`, `N/A` or `Nothing` (any case, with a bullet, bold, italics and a trailing period). Pure.
 */
export function guidanceConflicts(specText) {
  const section = markdownSection(specText, 'Guidance conflicts', { exact: true }) ?? [];
  const joined = section.map(({ text }) => text).join('\n');
  return stripHtmlComments(joined).split('\n')
    .map((text) => text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/^(\*\*|__|\*|_)(.*)\1$/, '$2').trim())
    .filter((l) => l && !NO_CONFLICT.test(l));
}

const FENCE = /^\s*(?:```|~~~)/;
const bare = (s) => s.replace(/[*`]/g, '').replace(/[.\s]+$/, '').trim();

/** `text` without its fenced code blocks (an unclosed fence hides the rest). */
function withoutFences(text) {
  let fenced = false;
  return String(text ?? '').replace(/\r/g, '').split('\n').filter((line) => {
    if (FENCE.test(line)) { fenced = !fenced; return false; }
    return !fenced;
  }).join('\n');
}

/** `text` split on `,` or `;` outside parentheses, each entry trimmed; empty entries dropped. */
function topLevel(text, separators) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && separators.includes(ch)) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((e) => e.trim()).filter(Boolean);
}

/** A skill name from an entry: a path form (`.claude/skills/lint/SKILL.md`, `skills/lint`) is its folder name; otherwise the leading token (up to whitespace or `(`). */
function skillName(entry) {
  const token = bare(entry).split(/[\s(]/)[0].replace(/[:,;.]+$/, '');
  const parts = token.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.length > 1 && /^skill\.md$/i.test(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] ?? '';
}

/**
 * The skill names on the spec's `Skills:` line inside `## Design` (a bullet, bold key, backticks, a trailing period, a path form and parenthesized notes are fine), in order and in the case written. `[]` for `Skills: none` or when there is no such line. Pure.
 */
export function specSkills(specText) {
  for (const { text } of markdownSection(withoutFences(specText), 'Design', { exact: true }) ?? []) {
    const m = /^[ \t]*(?:[-*+][ \t]+)?\**skills\**[ \t]*:\**[ \t]*(.*)$/i.exec(text);
    if (!m) continue;
    const names = topLevel(m[1], ',').map(skillName).filter(Boolean);
    return names.length === 1 && /^none$/i.test(names[0]) ? [] : names;
  }
  return [];
}

/**
 * The skill names (lower case) a review accounts for: those on the `Skills read:` and `Skills skipped:` lines of its `## Skills` section, outside code fences. An entry's name is its leading token, so a `(reason)` or a `- reason` after it is not read. `none` counts as no name. Pure.
 */
export function reviewSkills(reviewText) {
  const out = new Set();
  for (const { text } of markdownSection(withoutFences(reviewText), 'Skills', { exact: true }) ?? []) {
    const m = /^[ \t]*(?:[-*+][ \t]+)?\**skills[ \t]+(?:read|skipped)\**[ \t]*:\**[ \t]*(.*)$/i.exec(text);
    if (!m) continue;
    for (const entry of topLevel(m[1], ',;')) {
      const name = skillName(entry).toLowerCase();
      if (name && name !== 'none') out.add(name);
    }
  }
  return out;
}
