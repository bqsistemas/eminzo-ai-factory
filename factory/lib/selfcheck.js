// `job <id> selfcheck` (factory/bin/selfcheck <id>): what the builder runs, after committing and
// before it writes `STATUS: READY`. Deterministic and read-only; the gate stays the backstop.
// Only the rules that protect the product are problems and make it exit 1, one per line: a protected test changed (or could not be
// checked), uncommitted changes in a worktree and AI attribution lines in a commit message. Everything else is process accounting: it is a warning, printed (and shown to the
// reviewers and the approver by the gate) but never a reason to exit 1. With no problem it ends with `selfcheck: ok`.
//
// Problems (exit 1)
// 1. Protected tests. No path of `config.protected_tests` changed against the base (gate.js' rule).
// 2. Uncommitted changes. The worktree holds none (gate.js' rule).
// 3. AI attribution. No commit since the merge-base of the base and HEAD has a message line that starts with `Co-Authored-By:` or
//    `Claude-Session:` (any case): the builder role forbids them in every repository (commit-attribution.js).
// 4. A claim git does not back. At the build stage every file build.md `## Changes` names is touched by the round's delta since the
//    head the engine last gated or reviewed (round-delta.js: the same check `job <id> to gate` makes, read from git). A round with no
//    new commit is fine when it claims no file. The push is not checked here: the builder pushes after selfcheck.
//
// Warnings (printed, exit 0)
// 4. AC coverage. Each `AC-n` of the job's spec (spec.md; in lane xs the `## Scope` of intake.md)
//    must be referenced in a test file the branch added or changed since it left the base.
//    `config.selfcheck.ac_pattern` (a non-empty regex string; default `AC-\d+`, case-insensitive) finds a
//    reference. It is applied to the lines the diff ADDS to test files (a changed test counts through
//    its new lines; each line is cut at 2000 characters first); every match counts, and its last run
//    of digits names the AC, so `AC-1` in a JS `test('AC-1: ...')` or Go `t.Run("AC-1: ...")` and
//    `test_ac_1` in a Python `def test_ac_1` (pattern `(?:AC-|test_ac_)\d+`) all cover AC-1. A match
//    followed by `..` or `to` and another number (`AC-1..AC-3`) covers the whole range. In a spec, a
//    line that starts `AC-1, AC-2: ...` or `AC-1..AC-3: ...` defines each of those ACs.
// 5. plan.md. <job folder>/plan.md exists and has the four headings the builder role asks for.
// A job of 2 or more repositories (job.json `repos`) runs the protected tests, the AC coverage, the methods and the uncommitted changes once per repository that is not merged, in its own worktree
// against its own base, and prefixes each finding with the repository's name. The ACs of a repository are the ones the plan
// lists for it (`### <name>` of the spec); they must be named in a test ITS diff adds. A repository whose files show no way to
// run tests only gets a note, unless build.md names the AC. A repository with a factory uses its own protected tests and
// `ac_pattern`; one without uses none and the stack's pattern. plan.md and the Module map stay with the main repository.
// 3b. Verification methods. An AC says how it is verified: `- AC-1 [test]: Given ..., when ..., then ...` (`test`, `demo` or `inspect`;
//    no tag means `test`, so old specs, xs scopes and existing jobs keep working). `test` = behavior in code, written as a test
//    first; `demo` = a purely visual result the UI/UX lens checks; `inspect` = docs, copy, comments, styles, renames, read in the diff
//    by review-code. Three rules in code, not prose (all warnings):
//    a. only a `test` AC should be referenced in a test (rule 3 above);
//    b. when intake's risk is `high`, every AC must be `test` (high risk keeps strict TDD);
//    c. when the branch changes a behavior file (not a test, not documentation, not a style file, not a tooling, manifest or lock file such
//       as package.json, tsconfig, .eslintrc, .github/**, yarn.lock) at least one AC must be `test`. App config and data (data/*.json, i18n,
//       config/app.yaml, an OpenAPI spec, Helm values, .env) are behavior.
//    Documentation here is the same list as the gate's skip (docs-paths.js): `checks.docs_paths` when set, else the default. A team that sets
//    `[]` because its markdown is a runtime input gets no exemption for it. An unknown tag (`[x]`, `[WIP]`) is not a finding: it counts as
//    `test`, the strictest method, so an old spec keeps working.
// - Module map. factory/project.md does not mention the paths the branch added or moved
//   (project-map.js). The gate reports the same finding as informational and never fails on it, so
//   selfcheck does not fail on it either.
// - plan.md is longer than 30 lines.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { isMultiRepo, jobRepos } from '../job-repos.js';
import { contextWorktree } from './context.js';
import { diffEntries, isTestFile } from './diff.js';
import { isDocsPath } from './docs-paths.js';
import { protectedChanges, uncommitted } from './gate.js';
import { projectMapStatus } from './project-map.js';
import { generatedChecks, repoBase } from './repos.js';
import { sectionLines } from './section.js';
import { attributionProblems } from './commit-attribution.js';
import { deltaFindings } from './round-delta.js';
import { DEFAULT_AC_PATTERN, baseRef, jobDir, loadConfig, readText, run } from './util.js';

export { DEFAULT_AC_PATTERN };
export const MAX_LINE = 2000;
export const PLAN_MAX_LINES = 30;
export const PLAN_HEADINGS = Object.freeze(['Files that change', 'Order of work', 'Risks', 'Proof']);

// A spec line that defines ACs: a list item or table row starting with `AC-n`, then more numbers after `,`, `&`, `and`, `..` or `to`.
const SEP = String.raw`(?:,|&|\band\b|\.{2,3}|…|–|—|\bto\b)`;
const AC_HEAD = new RegExp(String.raw`^\s*(?:[-*]|\d+[.)]|\|)\s*(?:\*\*|\x60)?(AC-\d+(?:\s*${SEP}\s*(?:AC-)?\d+)*)(?:\*\*|\x60)?\s*(?:\[\s*([\w -]+?)\s*\])?`, 'i');
/** How an acceptance criterion is verified. A criterion with no tag is `test`. */
export const METHODS = Object.freeze(['test', 'demo', 'inspect']);
const RANGE_SEP = /^(?:\.{2,3}|…|–|—|to)$/i;
const MAX_SPAN = 200;

/** Numbers of `a, b`, `a..c` and `a to c` (a range fills every number between). */
function numbersOf(chunk) {
  const out = [];
  let prev = null;
  let range = false;
  for (const m of chunk.matchAll(/(\d+)|(\.{2,3}|…|–|—|\bto\b)/gi)) {
    if (m[2] !== undefined) { range = RANGE_SEP.test(m[2]); continue; }
    const n = Number(m[1]);
    if (range && prev !== null && n > prev && n - prev <= MAX_SPAN) for (let k = prev + 1; k < n; k += 1) out.push(k);
    out.push(n);
    prev = n;
    range = false;
  }
  return out;
}

/**
 * The criteria of a spec in order of first appearance: `{ n, method }`. `method` is the `[tag]` right after the id (`AC-1 [demo]:`;
 * a tag on a list of ids applies to each), `test` when there is none or when it is not one of the three methods (`[x]`, `[WIP]`).
 */
export function acCriteria(lines) {
  const out = [];
  for (const line of lines) {
    const m = AC_HEAD.exec(line);
    if (!m) continue;
    const word = m[2]?.trim().toLowerCase();
    const method = METHODS.includes(word) ? word : 'test'; // any other tag is ignored: test is the strictest method
    for (const n of numbersOf(m[1])) if (!out.some((c) => c.n === n)) out.push({ n, method });
  }
  return out;
}

/**
 * The lines of a normal-lane spec that define its criteria: the `## Acceptance criteria` section (a multi-repo spec keeps its
 * `### <repo>` sub-headings inside it), so an AC mentioned elsewhere (an Assumptions bullet) is not a definition. A legacy spec with no
 * such section returns every line, as before.
 */
export function specCriteriaLines(text) {
  const section = sectionLines(text, 'Acceptance criteria');
  return section ? section.map((l) => l.text) : String(text ?? '').split('\n');
}

/**
 * The criteria of `## Acceptance criteria` as the engine reads them, grouped by `### <repo>` sub-heading: `[{ heading, criteria: [{ n, method }] }]`
 * (`heading` is null before the first sub-heading). A number is listed once, in the first group that defines it. [] when there is no section.
 */
export function specCriteriaGroups(text) {
  const groups = [];
  const seen = new Set();
  for (const { text: line } of sectionLines(text, 'Acceptance criteria') ?? []) {
    const h = /^###\s+(.*?)\s*#*\s*$/.exec(line);
    if (h || !groups.length) groups.push({ heading: h ? h[1] : null, lines: [] });
    if (!h) groups.at(-1).lines.push(line);
  }
  return groups
    .map(({ heading, lines }) => ({ heading, criteria: acCriteria(lines).filter((c) => !seen.has(c.n)) }))
    .map((g) => { g.criteria.forEach((c) => seen.add(c.n)); return g; })
    .filter((g) => g.criteria.length);
}

/** Every definition `{ n, method, line }` among `lines` (`line` is the index in `lines`), repeats included. */
function definitions(lines) {
  const out = [];
  lines.forEach((line, at) => {
    const m = AC_HEAD.exec(line);
    if (!m) return;
    const word = m[2]?.trim().toLowerCase();
    const method = METHODS.includes(word) ? word : 'test';
    for (const n of numbersOf(m[1])) out.push({ n, method, line: at });
  });
  return out;
}

/**
 * What is wrong with the criteria of a normal-lane spec, as sentences that name the AC and the rule (the spec writer fixes them):
 * a. there is no `## Acceptance criteria` section, or it defines no AC; b. an AC is defined twice in it with different methods (no tag and an unknown tag
 * count as `test`; the same method twice is fine); c. a line outside it that reads as a definition names an AC the section does not
 * define (a criterion under the wrong heading would be dropped silently). A mention of an AC the section defines is fine.
 * Lines inside a code fence outside the section are examples, not definitions.
 */
export function specCriteriaProblems(text) {
  const section = sectionLines(text, 'Acceptance criteria');
  const inside = section ? definitions(section.map((l) => l.text)) : [];
  if (!inside.length) return ['spec.md has no ## Acceptance criteria section with criteria in it: the criteria are read only from it, so put every `- AC-n [test|demo|inspect]: ...` line under that heading'];
  const problems = [];
  const methods = new Map();
  for (const d of inside) methods.set(d.n, [...(methods.get(d.n) ?? new Set()), d.method].filter((m, i, all) => all.indexOf(m) === i));
  for (const [n, list] of methods) {
    if (list.length > 1) problems.push(`AC-${n} is defined more than once with different methods (${list.map((m) => `[${m}]`).join(' and ')}): an acceptance criterion has one method`);
  }
  const inSection = new Set(section.map((l) => l.n));
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  let fenced = false;
  const outside = lines.map((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return ''; }
    return fenced || inSection.has(i + 1) ? '' : line;
  });
  const defined = new Set(methods.keys());
  const reported = new Set();
  for (const d of definitions(outside)) {
    if (defined.has(d.n) || reported.has(d.n)) continue;
    reported.add(d.n);
    problems.push(`AC-${d.n} is written outside ## Acceptance criteria (line ${d.line + 1}) and the section does not define it: move it under \`## Acceptance criteria\`, or reword the line so it does not start with AC-n`);
  }
  return problems;
}

/**
 * Why the engine refuses spec.md outright, or null: it cannot read ANY acceptance criterion. The job engine (assertSpecCriteria)
 * and the job worker's Stop hook both use this, so the hook blocks exactly what the transition would refuse.
 */
export function specCriteriaRefusal(text) {
  if (acCriteria(specCriteriaLines(text)).length) return null;
  return `the acceptance criteria in spec.md are not valid: ${specCriteriaProblems(text).join('; ')}; the spec writer fixes them`;
}

/** The AC numbers of a spec, in order of first appearance. */
export const acNumbers = (lines) => acCriteria(lines).map((c) => c.n);

/** `Map<number, method>` of a spec's criteria. */
export const acMethods = (lines) => new Map(acCriteria(lines).map((c) => [c.n, c.method]));

// Test files the shared `isTestFile` does not know: Go `_test.go`, Python `test_*.py` / `*_test.py`.
const MORE_TESTS = [/_test\.(go|py)$/, /(^|\/)test_[^/]*\.py$/];
const isTest = (path) => isTestFile(path) || MORE_TESTS.some((re) => re.test(path));

/**
 * The lines the branch adds to test files since it left `base`: `{ path, lines[] }` per file, or an error.
 * Files come from `--name-only -z` (any name, spaces included) and each is diffed on its own, so an added
 * line that looks like a header (`++ x`) is content: after the first `@@`, every `+` line is an addition.
 */
export function addedTestLines(worktree, base) {
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd: worktree });
  if (mb.status !== 0) return { error: `git merge-base ${base} HEAD failed`, files: [] };
  const from = mb.stdout.trim();
  const names = run('git', ['-c', 'core.quotepath=off', 'diff', '--name-only', '-z', '--no-renames', from, 'HEAD'], { cwd: worktree });
  if (names.status !== 0) return { error: 'git diff failed', files: [] };
  const files = [];
  for (const path of names.stdout.split('\0').filter(Boolean)) {
    if (!isTest(path)) continue;
    const diff = run('git', ['diff', '-U0', '--no-color', '--no-renames', from, 'HEAD', '--', path], { cwd: worktree });
    if (diff.status !== 0) return { error: `git diff failed for ${path}`, files: [] };
    const lines = [];
    let inHunk = false;
    for (const line of diff.stdout.split('\n')) {
      if (line.startsWith('@@')) inHunk = true;
      else if (inHunk && line.startsWith('+')) lines.push(line.slice(1));
    }
    files.push({ path, lines });
  }
  return { error: null, files };
}

/**
 * The test files a branch adds and changes and the lines it adds to them, from `diffEntries` (path, status, added lines per file).
 * A deleted file counts for neither. Renames are not followed (they are a deletion plus an addition: the new name counts as added), and a
 * binary or mode-only change counts as a changed file with no lines.
 */
export function testCounts(entries) {
  const out = { files_added: 0, files_changed: 0, lines_added: 0 };
  for (const e of entries) {
    if (e.status === 'D' || !isTest(e.path)) continue;
    out[e.status === 'A' ? 'files_added' : 'files_changed'] += 1;
    out.lines_added += e.added ?? 0;
  }
  return out;
}

/** The counts of every repository added up, with each repository's under `repos`. */
export function sumTestCounts(byRepo) {
  const list = Object.values(byRepo);
  const sum = (key) => list.reduce((n, c) => n + c[key], 0);
  return { files_added: sum('files_added'), files_changed: sum('files_changed'), lines_added: sum('lines_added'), repos: byRepo };
}

/** `testCounts` of one worktree against its base: two git calls (`diffEntries`) whatever the number of files, or null when git cannot say. */
function branchTestCounts(worktree, base) {
  const entries = diffEntries(worktree, base, 'HEAD');
  return entries ? testCounts(entries) : null;
}

/**
 * The tests a job adds, the whole branch against its base: `{files_added, files_changed, lines_added}`, and for a job with several
 * repositories also `repos` (one entry per repository that is not merged). Null when git cannot say for any of them. Read-only.
 */
export function jobTestCounts(config, job) {
  const byRepo = {};
  for (const entry of jobRepos(job).filter((r) => !r.merged && typeof r.worktree === 'string')) {
    try {
      const counts = branchTestCounts(entry.worktree, repoBase(config, entry).base);
      if (counts) byRepo[entry.name ?? 'main'] = counts;
    } catch { /* a repository whose base cannot be read has no count */ }
  }
  const names = Object.keys(byRepo);
  if (!names.length) return null;
  return isMultiRepo(job) ? sumTestCounts(byRepo) : byRepo[names[0]];
}

/** The AC numbers some added test line references, through `pattern`. */
function referenced(files, pattern) {
  const found = new Set();
  for (const { lines } of files) {
    for (const full of lines) {
      const line = full.slice(0, MAX_LINE);
      for (const m of line.matchAll(pattern)) {
        const digits = m[0].match(/\d+/g);
        if (!digits) continue;
        // `AC-1..AC-3` / `AC-1 to 3`: the match covers the first number, the text after it the range.
        const tail = /^\s*(?:\.{2,3}|…|–|—|\bto\b)\s*[A-Za-z_-]*?(\d+)/i.exec(line.slice(m.index + m[0].length));
        const from = Number(digits[digits.length - 1]);
        for (const n of numbersOf(`${from}${tail ? `..${tail[1]}` : ''}`)) found.add(n);
        if (m[0].length === 0) pattern.lastIndex += 1;
      }
    }
  }
  return found;
}

// Style files: a change that is only styling is judged by looking at it (`demo`), not by a test.
const STYLE = /\.(?:css|scss|sass|less)$/i;
// Tooling, manifest and lock files: a changed line is read in the diff (`inspect`), not proven by a new test. The gate still runs the whole
// suite for them (they are not docs), so the tests that exist catch a break. Matched by basename (any depth) or by folder. App config and
// data (`data/*.json`, `i18n/*.json`, `config/app.yaml`, an OpenAPI spec, Helm values, `.env`) change what the program does: they are behavior.
const TOOLING_NAME = new RegExp(String.raw`^(?:${[
  'package-lock\\.json', 'npm-shrinkwrap\\.json', 'yarn\\.lock', 'pnpm-lock\\.yaml', 'go\\.sum', 'Cargo\\.lock', 'poetry\\.lock', 'Pipfile\\.lock', 'Gemfile\\.lock', 'composer\\.lock',
  'package\\.json', 'pyproject\\.toml', 'go\\.mod', 'Cargo\\.toml', 'Gemfile', 'pom\\.xml', 'build\\.gradle(?:\\.kts)?', 'settings\\.gradle(?:\\.kts)?', 'requirements[\\w.-]*\\.txt', 'Pipfile',
  'tsconfig[\\w.-]*\\.json', 'jsconfig[\\w.-]*\\.json', '\\.eslintrc(?:\\.[\\w.]+)?', 'eslint\\.config\\.\\w+', '\\.prettierrc(?:\\.[\\w.]+)?', 'prettier\\.config\\.\\w+', '\\.editorconfig', '\\.npmrc', '\\.nvmrc',
  '\\.node-version', '\\.python-version', '\\.ruby-version', '\\.tool-versions', '\\.gitignore', '\\.gitattributes', '\\.dockerignore', 'renovate\\.json', '\\.gitlab-ci\\.yml',
].join('|')})$`, 'i');
const TOOLING_DIR = /^(?:\.github|\.circleci)\//i;
const isTooling = (path) => TOOLING_DIR.test(path) || TOOLING_NAME.test(path.slice(path.lastIndexOf('/') + 1));

/** Every path the branch changed since it left `base` (deleted and renamed files by their old and new path), or an error. */
function changedPaths(worktree, base) {
  const mb = run('git', ['merge-base', base, 'HEAD'], { cwd: worktree });
  if (mb.status !== 0) return { error: `git merge-base ${base} HEAD failed`, paths: [] };
  const names = run('git', ['-c', 'core.quotepath=off', 'diff', '--name-only', '-z', '--no-renames', mb.stdout.trim(), 'HEAD'], { cwd: worktree });
  if (names.status !== 0) return { error: 'git diff failed', paths: [] };
  return { error: null, paths: names.stdout.split('\0').filter(Boolean) };
}

/** The changed paths that are behavior: not a test, not documentation (`checks.docs_paths` when set, else the default list), not a style, tooling, manifest or lock file. */
export const behaviorFiles = (paths, config) => paths.filter((p) => !isTest(p) && !isDocsPath(p, config) && !STYLE.test(p) && !isTooling(p));

const listed = (paths) => `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? `, and ${paths.length - 5} more` : ''}`;

/**
 * The verification-method rules (see the header, 1b) for `criteria` (`{ n, method }`) against the paths a branch changed.
 * `ids` names a criterion in a message (`AC-1`, or `AC-1` of the repository in a multi-repository job).
 */
function methodProblems(criteria, { risk, paths, config }) {
  const problems = [];
  for (const c of criteria) {
    if (risk === 'high' && c.method !== 'test') problems.push(`AC-${c.n} is [${c.method}] but the risk is high: every criterion of a high-risk job must be [test]`);
  }
  const behavior = behaviorFiles(paths, config);
  if (behavior.length && criteria.length && !criteria.some((c) => c.method === 'test')) {
    problems.push(`the branch changes behavior files (${listed(behavior)}) but no criterion is [test]: a change to behavior needs at least one criterion proven by an automated test`);
  }
  return problems;
}

/** The warnings of the AC coverage and verification-method rules (process accounting, never a problem). */
function coverageWarnings(root, job, config, worktree, base, notes) {
  const xs = job.lane === 'xs';
  const name = xs ? 'intake.md ## Scope' : 'spec.md';
  const text = readText(join(jobDir(root, job.id), xs ? 'intake.md' : 'spec.md'));
  if (text === null) return [`${name}: the file is missing, so the acceptance criteria cannot be checked`];
  const criteria = acCriteria(xs ? (sectionLines(text, 'Scope') ?? []).map((l) => l.text) : specCriteriaLines(text));
  if (!criteria.length) return [`${name}: no acceptance criteria (AC-n) found`];
  const acs = criteria.filter((c) => c.method === 'test').map((c) => c.n); // only a [test] criterion needs a test
  let source = config.selfcheck?.ac_pattern;
  if (typeof source !== 'string' || !source) {
    if (source !== undefined) notes.push(`factory/config.json selfcheck.ac_pattern must be a non-empty string; using ${DEFAULT_AC_PATTERN}`);
    source = DEFAULT_AC_PATTERN;
  }
  let pattern;
  try {
    pattern = new RegExp(source, 'gi');
  } catch {
    return [`factory/config.json selfcheck.ac_pattern is not a valid regular expression: ${JSON.stringify(source)}`];
  }
  const added = addedTestLines(worktree, base);
  if (added.error) return [`AC coverage not checked: ${added.error}`];
  const seen = referenced(added.files, pattern);
  const changed = changedPaths(worktree, base);
  if (changed.error) return [`verification methods not checked: ${changed.error}`];
  return [
    ...acs.filter((n) => !seen.has(n)).map((n) => `AC-${n} has no test: no test added or changed in the diff against ${base} references it (pattern ${source}); it is a [test] criterion`),
    ...methodProblems(criteria, { risk: job.intake?.risk, paths: changed.paths, config }),
  ];
}

/** Problems and warnings of the job's plan.md: missing or lacking a `## ` heading (fenced lines do not count) is a problem; over 30 lines a warning. */
export function planFindings(root, job) {
  const text = readText(join(jobDir(root, job.id), 'plan.md'));
  if (text === null) return { problems: ['plan.md is missing: write it in the job folder before your first code edit'], warnings: [] };
  const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
  const headings = new Set();
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced) {
      const h = /^##\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
      if (h) headings.add(h);
    }
  }
  const missing = PLAN_HEADINGS.filter((h) => !headings.has(h));
  return {
    problems: missing.length ? [`plan.md lacks the heading${missing.length > 1 ? 's' : ''}: ${missing.map((h) => `## ${h}`).join(', ')}`] : [],
    warnings: lines.length > PLAN_MAX_LINES ? [`plan.md has ${lines.length} lines (the limit is ${PLAN_MAX_LINES}); the code reviewer files a [minor]`] : [],
  };
}

/**
 * Everything selfcheck found for the job's branch.
 * @param {string} root the main checkout
 * @param {object} job the parsed job.json
 * @param {object} config the effective config
 * @returns {{problems: string[], warnings: string[]}} problems fail the check; warnings and notes are only printed
 */
export function selfcheckFindings(root, job, config) {
  const found = isMultiRepo(job) ? multiRepoFindings(root, job, config) : singleRepoFindings(root, job, config);
  // build.md's claims against git (the same check build>gate makes), only while the builder is building; the push comes after selfcheck.
  const delta = job.stage === 'build' ? deltaFindings(root, config, job, { pushed: false }) : { problems: [], notes: [] };
  return { ...found, warnings: [...found.warnings, ...delta.notes], problems: [...found.problems, ...delta.problems, ...contextProblems(root, job)] };
}

/**
 * A context worktree (the read-only copy of a related repository's base) with changes is a problem: only the builder's hook guards it,
 * the spec writer and the reviewers rely on the role text. A worktree that is not there is no problem. The path is derived, never
 * read from job.json.
 */
function contextProblems(root, job) {
  const problems = [];
  for (const name of Object.keys(job.context ?? {})) {
    const worktree = contextWorktree(root, name, job.id);
    if (!existsSync(worktree)) continue;
    problems.push(...uncommitted(worktree).map((p) => `context ${name}: ${p}`));
  }
  return problems;
}

/** One problem per commit of the branch with an AI attribution line, or the git error that kept it from being checked. */
function attributionFindings(worktree, base) {
  const found = attributionProblems(worktree, base);
  if (found.error) return [`AI attribution not checked: ${found.error}`];
  return found.commits.map((c) => `AI attribution in commit ${c.sha.slice(0, 7)}: ${c.line}; rewrite the commit message without it`);
}

function singleRepoFindings(root, job, config) {
  const { base } = baseRef(config);
  const worktree = job.worktree;
  if (!worktree) return { problems: ['the job has no worktree'], warnings: [] };
  const warnings = [];
  const problems = [];
  warnings.push(...coverageWarnings(root, job, config, worktree, base, warnings));
  const guard = protectedChanges(worktree, base, config.protected_tests ?? []);
  if (guard.error) problems.push(`protected tests not checked: ${guard.error}`);
  problems.push(...guard.paths.map((p) => `protected test changed (the gate fails the round): ${p}`));
  problems.push(...attributionFindings(worktree, base));
  const plan = planFindings(root, job);
  warnings.push(...plan.problems, ...plan.warnings);
  const map = projectMapStatus(worktree, base);
  if (map.status === 'stale') {
    warnings.push(`Module map in factory/project.md does not mention: ${map.paths.slice(0, 20).join(', ')}${map.paths.length > 20 ? `, and ${map.paths.length - 20} more` : ''} (the gate reports it too, without failing)`);
  }
  problems.push(...uncommitted(worktree));
  return { problems, warnings };
}

/** The regular expression that finds an AC in a test of a repository: its own `ac_pattern`, else the stack's, else the default. */
function patternOf(source) {
  try {
    return { pattern: new RegExp(source, 'gi'), source };
  } catch {
    return { error: `the AC pattern is not a valid regular expression: ${JSON.stringify(source)}` };
  }
}

/** The config a related repository's own factory has, or null (no factory, or one that cannot be read). */
function ownConfigOf(entry) {
  if (entry.factory !== 'installed' || typeof entry.checkout !== 'string') return null;
  try {
    return loadConfig(entry.checkout);
  } catch {
    return null;
  }
}

/** The findings of one repository of a multi-repository job: its ACs (warnings), its protected tests and its uncommitted files (problems). */
function repoFindings(root, job, config, entry, methods) {
  const problems = [];
  const warnings = [];
  const say = (text) => `${entry.name}: ${text}`;
  const worktree = entry.worktree;
  if (typeof worktree !== 'string' || !worktree) return { problems: [say('the repository has no worktree')], warnings };
  const { base } = repoBase(config, entry);
  const own = entry.main ? config : ownConfigOf(entry);
  const generated = entry.main || own ? null : generatedChecks(worktree);
  const noTests = generated?.verification === 'none';
  let source = own?.selfcheck?.ac_pattern;
  if (typeof source !== 'string' || !source) source = generated?.acPattern ?? DEFAULT_AC_PATTERN;
  const compiled = patternOf(source);
  if (compiled.error) {
    warnings.push(say(compiled.error));
  } else if (entry.acs?.length) {
    const added = addedTestLines(worktree, base);
    if (added.error) {
      warnings.push(say(`AC coverage not checked: ${added.error}`));
    } else {
      const seen = referenced(added.files, compiled.pattern);
      const notes = readText(join(jobDir(root, job.id), 'build.md')) ?? '';
      for (const id of entry.acs) {
        const n = Number(/\d+/.exec(id)?.[0]);
        if (seen.has(n) || (methods.get(n) ?? 'test') !== 'test') continue;
        if (!noTests) warnings.push(say(`${id} has no test: no test added or changed in the diff against ${base} references it (pattern ${source})`));
        else if (!new RegExp(`\\b${id}\\b`, 'i').test(notes)) warnings.push(say(`${id} is not named in a test (no tests detected there); say how you proved it in build.md`));
      }
    }
  }
  if (entry.acs?.length) {
    const changed = changedPaths(worktree, base);
    if (changed.error) warnings.push(say(`verification methods not checked: ${changed.error}`));
    else {
      const criteria = entry.acs.map((id) => { const n = Number(/\d+/.exec(id)?.[0]); return { n, method: methods.get(n) ?? 'test' }; });
      warnings.push(...methodProblems(criteria, { risk: job.intake?.risk, paths: changed.paths, config: own ?? config }).map(say));
    }
  }
  if (own) {
    const guard = protectedChanges(worktree, base, own.protected_tests ?? []);
    if (guard.error) problems.push(say(`protected tests not checked: ${guard.error}`));
    problems.push(...guard.paths.map((p) => say(`protected test changed (the gate fails the round): ${p}`)));
  }
  problems.push(...attributionFindings(worktree, base).map(say));
  problems.push(...uncommitted(worktree).map(say));
  return { problems, warnings };
}

/** selfcheckFindings for a job of 2 or more repositories (see the header). */
function multiRepoFindings(root, job, config) {
  const problems = [];
  const warnings = [];
  const criteria = acCriteria(specCriteriaLines(readText(join(jobDir(root, job.id), 'spec.md')) ?? ''));
  const methods = new Map(criteria.map((c) => [c.n, c.method]));
  for (const entry of jobRepos(job)) {
    if (entry.merged) continue;
    const found = repoFindings(root, job, config, entry, methods);
    problems.push(...found.problems);
    warnings.push(...found.warnings);
  }
  const plan = planFindings(root, job);
  warnings.push(...plan.problems, ...plan.warnings);
  const mainEntry = jobRepos(job).find((r) => r.main);
  const map = mainEntry?.worktree ? projectMapStatus(mainEntry.worktree, baseRef(config).base) : { status: 'fresh', paths: [] };
  if (map.status === 'stale') {
    warnings.push(`Module map in factory/project.md does not mention: ${map.paths.slice(0, 20).join(', ')}${map.paths.length > 20 ? `, and ${map.paths.length - 20} more` : ''} (the gate reports it too, without failing)`);
  }
  return { problems, warnings };
}
