// `eminzo doctor`: checks what the factory needs on this machine and, inside a repository, that
// the repository can run this engine. Prints one line per check; exits 1 when any check fails.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkEngineRange, engineRangeInfo } from './engine.js';
import { nodeSupported } from './semver.js';
import { PARTIAL, hasCommittedEngine, readInstallManifest, repoRoot, tilde } from './paths.js';
import { loadManifest, toolStatus } from './tools.js';

// The engine's pure helpers for related repositories: this repo's source first, the packaged engine after.
async function engineModule(name) {
  const candidates = [`../../factory/lib/${name}`, `../dist/factory/lib/${name}`].map((p) => new URL(p, import.meta.url));
  const found = candidates.find((u) => existsSync(u));
  if (!found) throw new Error(`the engine's ${name} module is missing; looked for ${candidates.map((u) => fileURLToPath(u)).join(' and ')}`);
  return import(found);
}
const { relatedReposProblems } = await engineModule('related-repos.js');
const { setupStatus } = await engineModule('setup-status.js');
const { adrCheckStatus } = await engineModule('adr-checks.js');
const { probeSqlite } = await engineModule('index-db.js');

// The root instruction files every agent reads. Advice only: the working tree is read, not the pinned commit.
const ROOT_GUIDES = ['CLAUDE.md', 'AGENTS.md'];
const ROOT_GUIDE_LINES = 100;
function rootGuideLines(root, name) {
  try { return readFileSync(join(root, name), 'utf8').split('\n').filter((l, i, all) => i < all.length - 1 || l !== '').length; } catch { return 0; }
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function onPath(name, env) {
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch { /* not here */ }
  }
  return null;
}

/** The `related_repos` check: only when the config parses as an object and has the key. A problem is a warning. Returns the config (or null). */
function addRelatedRepos(add, configFile) {
  let config;
  try { config = JSON.parse(readFileSync(configFile, 'utf8')); } catch { return null; }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
  if (!Object.hasOwn(config, 'related_repos')) return config;
  const problems = relatedReposProblems(config);
  if (!problems.length) {
    add('related_repos', 'ok', 'related repositories', `${config.related_repos.length} listed`);
    return config;
  }
  const detail = problems.map((p) => {
    const where = p.index === null ? 'the list' : `entry ${p.index}${p.repo === null ? '' : ` ${JSON.stringify(p.repo)}`}`;
    return `${where}: ${p.reason}`;
  }).join('; ');
  add('related_repos', 'warn', 'related repositories', detail);
  return config;
}

/**
 * Every check, with a stable `id` for tools that read `eminzo doctor --json` (node, sqlite, git, gh, path, adapters,
 * repository, engine, setup), and the state of the repository of `cwd` (null outside a repository).
 * @returns {{ results: { id: string, level: 'ok'|'warn'|'fail', name: string, detail: string, installed?: string, range?: string | null, direction?: string, suggested?: string | null }[],
 *   repository: { root: string, enabled: boolean, committedEngine: boolean, engine: string | null, engineOk: boolean | null, setup: boolean } | null }}
 */
export function checks({ version, home, env = process.env, cwd = process.cwd(), probe = probeSqlite }) {
  const out = [];
  const add = (id, level, name, detail, extra = {}) => out.push({ id, level, name, detail, ...extra });
  const done = (repository = null) => ({ results: out, repository });

  const nodeOk = nodeSupported(process.versions.node);
  add('node', nodeOk ? 'ok' : 'fail', 'node', nodeOk ? process.versions.node : `${process.versions.node}; the factory needs Node.js 22.13 or newer`);

  const sqlite = probe();
  add('sqlite', sqlite.ok ? 'ok' : 'fail', 'node:sqlite', sqlite.ok ? 'loads (the local job index)'
    : `does not load (${sqlite.error}); install Node.js 22.13 or newer and run eminzo again`);

  const git = spawnSync('git', ['--version'], { env, encoding: 'utf8' });
  add('git', git.status === 0 ? 'ok' : 'fail', 'git', git.status === 0 ? git.stdout.trim() : 'not found; install git');

  const gh = env.FACTORY_GH || 'gh';
  const auth = spawnSync(gh, ['auth', 'status'], { env, encoding: 'utf8' });
  if (auth.error) add('gh', 'fail', 'gh', 'not found; install the GitHub CLI (https://cli.github.com)');
  else add('gh', auth.status === 0 ? 'ok' : 'fail', 'gh', auth.status === 0 ? 'signed in' : 'not signed in; run: gh auth login');

  const found = onPath('eminzo', env);
  add('path', found ? 'ok' : 'fail', 'eminzo on PATH', found ?? 'not found; Claude Code and Codex call `eminzo`, so its folder must be on the PATH they start with');

  const manifest = readInstallManifest(home);
  if (!manifest) add('adapters', 'fail', 'adapters', 'not installed; run: eminzo install');
  else if (manifest.version === PARTIAL) add('adapters', 'fail', 'adapters', 'the last install skipped files; run: eminzo install --force');
  else if (manifest.version !== version) add('adapters', 'fail', 'adapters', `installed by eminzo ${manifest.version}, this is ${version}; run: eminzo install`);
  else {
    const missing = manifest.files.filter((f) => !existsSync(join(home, f.path))).map((f) => tilde(f.path));
    const changed = manifest.files.filter((f) => existsSync(join(home, f.path)) && sha256(readFileSync(join(home, f.path), 'utf8')) !== f.sha256).map((f) => tilde(f.path));
    if (missing.length) add('adapters', 'fail', 'adapters', `missing ${missing.join(', ')}; run: eminzo install`);
    else if (changed.length) add('adapters', 'warn', 'adapters', `changed since install: ${changed.join(', ')}`);
    else add('adapters', 'ok', 'adapters', `${manifest.files.length} files from eminzo ${version}`);
  }

  // Managed tools are optional: not installed is fine, broken is a warning (a job goes on without the capability).
  const toolManifest = loadManifest();
  for (const name of Object.keys(toolManifest)) {
    const s = toolStatus(name, { home, manifest: toolManifest });
    if (s.ok) add(`tool_${name}`, 'ok', name, `installed v${s.version} (${tilde(`.eminzo/tools/${name}/${s.version}`)})`);
    else if (s.installed) add(`tool_${name}`, 'warn', name, `broken: ${s.problem}; run: eminzo install --with ${name}`);
    else add(`tool_${name}`, 'ok', name, `not installed (optional; run: eminzo install --with ${name})`);
  }

  const root = repoRoot(cwd, env);
  if (!root) return done();
  const configFile = join(root, 'factory', 'config.json');
  const repository = { root, enabled: false, committedEngine: hasCommittedEngine(root), engine: null, engineOk: null, setup: false };
  if (!existsSync(configFile)) {
    add('repository', 'warn', 'repository', `${root} has no factory/config.json; run /eminzo-factory enable to add the factory`);
    return done(repository);
  }
  repository.enabled = true;
  if (repository.committedEngine) {
    add('engine', 'ok', 'engine range', 'this repository commits its own engine; eminzo runs that one');
    repository.engineOk = true;
  } else {
    let info = engineRangeInfo(null, version);
    try {
      const config = JSON.parse(readFileSync(configFile, 'utf8'));
      repository.engine = typeof config?.engine === 'string' ? config.engine : null;
      info = engineRangeInfo(repository.engine, version);
      const warning = checkEngineRange(config, version);
      repository.engineOk = true;
      add('engine', warning ? 'warn' : 'ok', 'engine range', warning ? warning.replace(/^warning: /, '') : `eminzo ${version} satisfies factory/config.json`, info);
    } catch (err) {
      repository.engineOk = false;
      add('engine', 'fail', 'engine range', err.message, info);
    }
  }
  const related = { config: addRelatedRepos(add, configFile) };
  let project = '';
  try { project = readFileSync(join(root, 'factory', 'project.md'), 'utf8'); } catch { /* missing */ }
  const status = setupStatus(project, related.config);
  repository.setup = status.state === 'complete';
  add('setup', repository.setup ? 'ok' : 'warn', 'setup', repository.setup ? 'factory/project.md is complete' : 'not finished; run /eminzo-factory setup');
  const { covered, not_covered: uncovered } = status.related;
  if (repository.setup && covered.length + uncovered.length) {
    add('related_setup', uncovered.length ? 'warn' : 'ok', 'related repositories in setup',
      uncovered.length ? `${uncovered.join(', ')} not in setup; configure their checkouts and run /eminzo-factory setup` : `${covered.length} described in factory/project.md`);
  }
  const long = ROOT_GUIDES.map((name) => ({ name, lines: rootGuideLines(root, name) })).filter((g) => g.lines > ROOT_GUIDE_LINES);
  if (long.length) {
    add('root_guides', 'warn', 'root instructions', `${long.map((g) => `${g.name} (${g.lines} lines)`).join(', ')} longer than ${ROOT_GUIDE_LINES} lines; the root file is read by every agent of every job, so move what only one folder needs into that folder's CLAUDE.md or AGENTS.md, .claude/rules or skills`);
  }
  const decisions = adrCheckStatus(root);
  if (decisions.accepted) {
    const n = decisions.accepted;
    const noun = `${n} accepted decision${n === 1 ? '' : 's'}`;
    add('adr_checks', 'ok', 'decisions with a check', decisions.missing.length ? `${noun}, ${decisions.missing.length} without a check (run eminzo init checks)` : `${noun}, all with a check`);
  }
  return done(repository);
}

/** @returns {number} exit status: 1 when any check fails */
export function doctor({ version, home, env, cwd, json = false, out = process.stdout }) {
  const { results, repository } = checks({ version, home, env, cwd });
  const failed = results.some((r) => r.level === 'fail');
  if (json) {
    out.write(`${JSON.stringify({ version, ok: !failed, checks: results, repository })}\n`);
  } else {
    for (const { level, name, detail } of results) out.write(`${level === 'ok' ? 'ok  ' : level === 'warn' ? 'warn' : 'FAIL'}  ${name}: ${detail}\n`);
  }
  return failed ? 1 : 0;
}
