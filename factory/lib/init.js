// factory/bin/init: writes a first draft of factory/project.md from the repo when the
// file is missing, and never overwrites an existing one. Deterministic: no network, no
// LLM. It fills what the repo states (manifest, scripts, top-level layout) and leaves
// the rest for a person to complete.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_AC_PATTERN } from './selfcheck.js';
import { simpleCommands, normalize } from './guard-tests.js';
import { acPattern, checksFor, commands, knownSuiteCommands, detectStack, monorepoOf, packageManager, prepareCommand, scriptCommand as scriptFor, span, stacksIn } from './stacks.js';
import { adrCheckStatus } from './adr-checks.js';
import { Usage, engineCommand, factoryRoot, isMain, run, runCli, writeAtomic } from './util.js';

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

function stackLines(root) {
  const lines = [];
  const pkg = readJson(join(root, 'package.json'));
  if (pkg) {
    const engine = pkg.engines?.node ? ` (engines.node ${pkg.engines.node})` : '';
    lines.push(`- Node.js${engine}${pkg.type === 'module' ? ', ES modules' : ''}`);
    const deps = Object.keys(pkg.dependencies ?? {});
    const dev = Object.keys(pkg.devDependencies ?? {});
    lines.push(`- Dependencies: ${deps.length ? deps.map((d) => `\`${d}\``).join(', ') : 'none'}`);
    if (dev.length) lines.push(`- Dev dependencies: ${dev.map((d) => `\`${d}\``).join(', ')}`);
  }
  const manifests = { 'pyproject.toml': 'Python', 'requirements.txt': 'Python', 'go.mod': 'Go', 'Cargo.toml': 'Rust', Gemfile: 'Ruby', 'pom.xml': 'Java (Maven)', 'build.gradle': 'Java/Kotlin (Gradle)' };
  for (const [file, name] of Object.entries(manifests)) if (existsSync(join(root, file))) lines.push(`- ${name} (\`${file}\`)`);
  return lines.length ? lines : ['- TODO: language, runtime and dependencies.'];
}

/** What the stack detection reads: the root entries, package.json, and any file's text. */
function repoOf(root) {
  return {
    files: readdirSync(root),
    packageJson: readJson(join(root, 'package.json')),
    read: (f) => { try { return readFileSync(join(root, f), 'utf8'); } catch { return ''; } },
  };
}

function commandLines(root) {
  const repo = repoOf(root);
  const found = stacksIn(repo.files);
  const detected = detectStack(repo);
  const stack = detected === 'none' ? found[0] : detected;
  if (!stack) return ['- Run: none detected (no manifest found)', '- Test: none detected', '- Build: none detected'];
  const c = commands(stack, repo);
  const out = [`- Run: ${c.run}`, `- Test: ${c.test}`, `- Build: ${c.build}`];
  const others = found.filter((s) => s !== stack);
  if (others.length) out.push(`- Also found: ${others.join(', ')}. The commands above are for ${stack}; add the others here.`);
  const scripts = stack === 'node' ? repo.packageJson?.scripts ?? {} : {};
  for (const [name, body] of Object.entries(scripts)) if (!['start', 'test', 'build'].includes(name)) out.push(`- ${span(scriptFor(packageManager(repo.files), name))}: runs ${span(String(body))}`);
  return out;
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor']);

/** Tracked top-level entries (git), or the visible ones in the folder. Sorted. */
function topLevel(root) {
  const res = run('git', ['ls-files'], { cwd: root });
  const names = new Set();
  if (res.status === 0 && res.stdout.trim()) {
    for (const path of res.stdout.split('\n').filter(Boolean)) {
      const [head, ...rest] = path.split('/');
      names.add(rest.length ? `${head}/` : head);
    }
  } else {
    for (const name of readdirSync(root)) {
      if (!name.startsWith('.') && !SKIP.has(name)) names.add(statSync(join(root, name)).isDirectory() ? `${name}/` : name);
    }
  }
  return [...names].filter((n) => !n.startsWith('.') && !SKIP.has(n.replace(/\/$/, ''))).sort();
}

/** The draft text. `today` is a YYYY-MM-DD string. */
export function renderProject(root, today) {
  const map = topLevel(root).map((name) => `- \`${name}\`: TODO what it does`);
  return [
    '# Project context',
    '',
    'Every factory agent reads this before working. Keep it short and current. The builder',
    'updates it in the same branch when a change alters the stack, the commands or the modules.',
    `This is a first draft written by \`${engineCommand('init')}\`; complete every TODO.`,
    '',
    '## Snapshot',
    '',
    `- ${today}, first draft from \`${engineCommand('init')}\`.`,
    '- TODO: what the project is, in one or two lines.',
    '',
    '## Stack',
    '',
    ...stackLines(root),
    '',
    '## Commands',
    '',
    ...commandLines(root),
    '',
    '## Testing',
    '',
    '- TODO: the test levels used here and what each may touch, the helper to use at each level, the command that runs one',
    '  test file, the expensive harnesses and when they are justified, and how a test cleans up what it creates.',
    '',
    '## Module map',
    '',
    'One line per module or folder: its path in backticks, then what it does. Use a folder or a',
    'glob (`lib/*`) to cover a group. The gate flags files a job adds that no line mentions.',
    '',
    ...(map.length ? map : ['- TODO: list the modules.']),
    '',
    '## Conventions',
    '',
    '- TODO: commit style, branch naming, test layout.',
    '',
  ].join('\n');
}

/** Writes factory/project.md unless it exists. @returns {{created: boolean, path: string}} */
export function initProject(root, today) {
  const path = join(root, 'factory/project.md');
  if (existsSync(path)) return { created: false, path };
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, renderProject(root, today));
  return { created: true, path };
}

/** Whether something is at `path`, a dangling symlink included. */
const present = (path) => { try { lstatSync(path); return true; } catch { return false; } };

/** Writes factory/checks.sh (mode 0755) unless something is there. @returns {{created: boolean, path: string, stack?: string, executable?: boolean}} */
export function initChecks(root) {
  const path = join(root, 'factory/checks.sh');
  if (present(path)) {
    let executable = true;
    try { executable = (statSync(path).mode & 0o111) !== 0; } catch { /* dangling link: nothing to run */ executable = false; }
    return { created: false, path, executable };
  }
  const { stack, script } = checksFor(repoOf(root));
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, script, { mode: 0o755 });
  renameSync(tmp, path);
  return { created: true, path, stack };
}

/**
 * Sets selfcheck.ac_pattern in factory/config.json to the stack's default, only while it still has the
 * generic default (a value somebody chose stays). The edit is anchored inside the "selfcheck" object, so the
 * rest of the file keeps its layout and no other key can match.
 * @returns {{changed: boolean, pattern?: string}}
 */
export function initAcPattern(root, stack) {
  const path = join(root, 'factory/config.json');
  const pattern = acPattern(stack);
  if (!existsSync(path) || pattern === DEFAULT_AC_PATTERN) return { changed: false };
  const text = readFileSync(path, 'utf8');
  if (readJson(path)?.selfcheck?.ac_pattern !== DEFAULT_AC_PATTERN) return { changed: false };
  const literal = JSON.stringify(DEFAULT_AC_PATTERN).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const re = new RegExp(`("selfcheck"\\s*:\\s*\\{[^{}]*?"ac_pattern"\\s*:\\s*)${literal}`);
  if (!re.test(text)) return { changed: false };
  writeFileSync(path, text.replace(re, (_, head) => `${head}${JSON.stringify(pattern)}`));
  return { changed: true, pattern };
}

/**
 * Writes `checks.suite_commands` (the full-run test commands of the checks.sh setup generated) into
 * factory/config.json when the key is absent; an existing value, even an empty list, stays. The edit is
 * anchored inside an existing "checks" object, so the rest of the file keeps its layout; without one the
 * file is rewritten with the key added.
 * @returns {{changed: boolean, suite?: string[]}}
 */
export function initSuiteCommands(root, suite) {
  const path = join(root, 'factory/config.json');
  if (!existsSync(path) || !Array.isArray(suite) || !suite.length) return { changed: false };
  const config = readJson(path);
  if (!config || typeof config !== 'object' || Array.isArray(config)) return { changed: false };
  if (config.checks !== undefined && (config.checks === null || typeof config.checks !== 'object' || Array.isArray(config.checks))) return { changed: false };
  if (Object.hasOwn(config.checks ?? {}, 'suite_commands')) return { changed: false };
  const text = readFileSync(path, 'utf8');
  const list = JSON.stringify(suite);
  const re = /("checks"\s*:\s*\{)(\s*)(?=\S)/;
  const rewrite = () => writeFileSync(path, `${JSON.stringify({ ...config, checks: { ...(config.checks ?? {}), suite_commands: suite } }, null, 2)}\n`);
  if (config.checks && re.test(text) && !/^\s*\}/.test(text.slice(text.search(re) + text.match(re)[0].length))) {
    writeFileSync(path, text.replace(re, (_, head, gap) => `${head}${gap}"suite_commands": ${list},${gap || ' '}`));
    // The first "checks" in the text may be a nested one: only the top-level key counts.
    const after = readJson(path)?.checks?.suite_commands;
    if (JSON.stringify(after) !== list) { writeFileSync(path, text); rewrite(); }
  } else {
    rewrite();
  }
  return { changed: true, suite };
}

/** Copies the commented factory/review.md template unless the repo has a review.md. @returns {{created: boolean, path: string}} */
export function initReview(root) {
  const path = join(root, 'factory/review.md');
  if (existsSync(path)) return { created: false, path };
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../templates/review.md', import.meta.url)), path);
  return { created: true, path };
}

const LOCKFILES = ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'npm-shrinkwrap.json'];
const MAX_CHECKS_BYTES = 1024 * 1024;

/** The text of an existing checks.sh, or null when it cannot be read (a dangling link, a folder, over 1 MB). */
function readChecks(path) {
  try {
    if (statSync(path).size > MAX_CHECKS_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * For an existing checks.sh: the known full-run test commands it contains, when config.json has no
 * `checks.suite_commands` yet, as the suggestion line to show a person. Never writes anything.
 * @returns {string[]} zero or one line
 */
export function suiteSuggestion(root, checksPath) {
  const config = readJson(join(root, 'factory/config.json'));
  if (!config || Object.hasOwn(config.checks ?? {}, 'suite_commands')) return [];
  const text = readChecks(checksPath);
  if (text === null) return [];
  const known = knownSuiteCommands();
  const found = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    for (const tokens of simpleCommands(line)) {
      const command = normalize(tokens).join(' ');
      if (known.includes(command) && !found.includes(command)) found.push(command);
    }
  }
  return found.length ? [`suggestion: add "suite_commands": ${JSON.stringify(found)} to "checks" in factory/config.json so the builder cannot run the full suite (the gate runs it)`] : [];
}

/**
 * `init checks`: writes factory/checks.sh when it is missing. When it exists, the repo is an Nx or Turborepo
 * workspace and the file does not name FACTORY_BASE (it checks every project on every job), it also proposes the
 * affected-only script and leaves the file byte-identical.
 * @returns {string[]} the lines to print
 */
export function initChecksReport(root) {
  return [...checksLines(root), ...adrAdvice(root)];
}

const STRUCTURAL_TOOL = Object.freeze({
  node: 'dependency-cruiser (a forbidden-dependency rule per decision)',
  python: 'import-linter (an import contract per decision)',
  maven: 'ArchUnit (an architecture test per decision)',
  gradle: 'ArchUnit (an architecture test per decision)',
});

/**
 * Advice on the accepted ADRs without a check (an `Enforced by:` line naming a file or a command), read from the tracked
 * files; nothing when there are none. Never writes anything.
 * @returns {string[]}
 */
function adrAdvice(root) {
  const { missing } = adrCheckStatus(root);
  if (!missing.length) return [];
  const repo = repoOf(root);
  const stack = detectStack(repo) === 'none' ? stacksIn(repo.files)[0] : detectStack(repo);
  const tool = STRUCTURAL_TOOL[stack];
  return [
    ...missing.map((m) => `suggestion: ${m.title} (${m.file}) has no check: ${m.reason}. Add a line "Enforced by: <path or command>" once a check keeps it true`),
    `suggestion: to check these decisions, ${tool ? `use ${tool}; ` : ''}Semgrep fits any stack. Make a failure say what to fix; see "Decisions with a check" in docs/guide.md`,
  ];
}

function checksLines(root) {
  const checks = initChecks(root);
  if (checks.created) return [`wrote ${checks.path} for the ${checks.stack} stack; review it`];
  const lines = [`factory/checks.sh already exists; left untouched`];
  if (!checks.executable) lines.push(`warning: ${checks.path} is not executable; run: chmod +x factory/checks.sh`);
  lines.push(...suiteSuggestion(root, checks.path));
  const repo = repoOf(root);
  const tool = stacksIn(repo.files).includes('node') ? monorepoOf(repo) : null;
  const text = tool ? readChecks(checks.path) : null;
  if (text === null || text.includes('FACTORY_BASE')) return lines;
  const { script } = checksFor(repo);
  if (!script.includes('FACTORY_BASE')) return lines; // no lint, typecheck or test target to narrow
  const what = tool === 'nx' ? ['an Nx workspace', 'project'] : ['a Turborepo workspace', 'package'];
  lines.push(
    `suggestion: this is ${what[0]} and factory/checks.sh checks every ${what[1]} on every job. To check only the ${what[1]}s a job changes, replace factory/checks.sh with:`,
    script.replace(/\n$/, ''),
  );
  const prepare = prepareCommand(repo.files);
  const lock = LOCKFILES.find((f) => repo.files.includes(f)) ?? 'package.json';
  if (prepare) lines.push(`base check prepare: ${prepare} (from ${lock}; set checks.prepare in factory/config.json to change it)`);
  return lines;
}

function main(args) {
  if (args.length > 1 || (args.length && !['review', 'checks'].includes(args[0]))) throw new Usage('init [review|checks]');
  if (args[0] === 'checks') {
    process.stdout.write(`${initChecksReport(factoryRoot()).join('\n')}\n`);
    return;
  }
  if (args[0] === 'review') {
    const review = initReview(factoryRoot());
    process.stdout.write(review.created ? `wrote ${review.path}; optional, edit or delete the sections you do not need\n` : `${review.path} already exists; left untouched\n`);
    return;
  }
  const today = process.env.FACTORY_TODAY || new Date().toISOString().slice(0, 10);
  const root = factoryRoot();
  const { created, path } = initProject(root, today);
  process.stdout.write(created ? `wrote ${path}; review it and fill every TODO\n` : `${path} already exists; left untouched\n`);
  const checks = initChecks(root);
  process.stdout.write(checks.created ? `wrote ${checks.path} for the ${checks.stack} stack; review it\n` : `${checks.path} already exists; left untouched\n`);
  if (!checks.created && !checks.executable) process.stdout.write(`warning: ${checks.path} is not executable; run: chmod +x factory/checks.sh\n`);
  if (!checks.created) for (const line of suiteSuggestion(root, checks.path)) process.stdout.write(`${line}\n`);
  const generated = checks.created ? checksFor(repoOf(root)) : null;
  const stack = checks.stack ?? checksFor(repoOf(root)).stack;
  const suite = generated ? initSuiteCommands(root, generated.suite) : { changed: false };
  if (suite.changed) process.stdout.write(`set checks.suite_commands to ${JSON.stringify(suite.suite)} in factory/config.json; the builder's guard-tests hook refuses these\n`);
  const ac = initAcPattern(root, stack);
  if (ac.changed) process.stdout.write(`set selfcheck.ac_pattern to ${ac.pattern} in factory/config.json\n`);
}

if (isMain(import.meta.url)) runCli(main);
