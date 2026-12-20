// `eminzo doctor`: checks what the factory needs on this machine (environment, runtimes, the standalone install, tools) and, inside a
// repository, that the repository can run this engine. Each check is ok, warn, error or info; every one that is not ok carries the
// command that fixes it. The report is drawn by doctor-render.js; exits 1 only when a check is an error (ADR 0005).
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderDoctor, summarize } from './doctor-render.js';
import { checkEngineRange, engineRangeInfo } from './engine.js';
import { binDir, cliDir, launcherPath } from './launcher.js';
import { MCP_TOOLS, findOnPath, readEntry } from './mcp-register.js';
import { PARTIAL, hasCommittedEngine, readInstallManifest, repoRoot, tilde } from './paths.js';
import { binOnPath, blockInRc, detectShell, pathLine } from './path-setup.js';
import { runProbe, versionOf } from './probe.js';
import { RUNTIME_IDS, RUNTIME_LABELS, detectRuntimesSync } from './runtimes.js';
import { readCurrent } from './self-install.js';
import { MIN_NODE, nodeSupported } from './semver.js';
import { loadManifest, toolStatus } from './tools.js';
import { capabilityRows, changeCommand } from './capabilities-cmd.js';
import { clean } from './tui/render.js';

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
const { legacyRepoPrices } = await engineModule('prices.js');

// The root instruction files every agent reads. Advice only: the working tree is read, not the pinned commit.
const ROOT_GUIDES = ['CLAUDE.md', 'AGENTS.md'];
const ROOT_GUIDE_LINES = 100;
function rootGuideLines(root, name) {
  try { return readFileSync(join(root, name), 'utf8').split('\n').filter((l, i, all) => i < all.length - 1 || l !== '').length; } catch { return 0; }
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Every executable called `name` on the PATH, in order. */
function allOnPath(name, env) {
  const found = [];
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      found.push(join(dir, name));
    } catch { /* not here */ }
  }
  return found;
}
const onPath = (name, env) => allOnPath(name, env)[0] ?? null;
const real = (file) => { try { return realpathSync(file); } catch { return file; } };
const executable = (file) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } };
const firstLine = (text) => clean(String(text).trim().split('\n')[0]);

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

const GROUPS = {
  environment: ['node', 'node_launcher', 'sqlite', 'git', 'gh', 'gh_scopes'],
  runtimes: ['runtime_claude', 'runtime_codex', 'runtimes'],
  install: ['cli_copy', 'launcher', 'path_bin', 'path', 'shadow', 'permissions', 'adapters', 'mcp_claude', 'mcp_codex'],
};
const groupOf = (id) => Object.entries(GROUPS).find(([, ids]) => ids.includes(id))?.[0] ?? (id.startsWith('tool_') ? 'tools' : id.startsWith('cap_') ? 'capabilities' : 'repository');
const LABELS = {
  node: 'Node', node_launcher: 'Launcher Node', sqlite: 'node:sqlite', git: 'Git', gh: 'GitHub CLI', gh_scopes: 'Token scopes', runtimes: 'Runtimes',
  cli_copy: 'CLI copy', launcher: 'Launcher', path_bin: '~/.eminzo/bin', path: 'eminzo on PATH', shadow: 'Other copies', permissions: 'Permissions', adapters: 'Skills, agents',
  mcp_claude: 'MCP, Claude Code', mcp_codex: 'MCP, Codex', engine: 'Engine range', setup: 'Setup', related_repos: 'Related repos', related_setup: 'Related setup',
  root_guides: 'Root guides', adr_checks: 'Decisions', repository: 'Repository',
};
const TOOL_LABELS = { codegraph: 'CodeGraph', engram: 'Engram' };
const REQUIRED_SCOPES = ['repo', 'read:org'];

/** The scopes `gh auth status` lists ("Token scopes: 'gist', 'repo'"), or null when it lists none. */
const scopesOf = (text) => {
  const line = String(text).match(/Token scopes:[ \t]*(.*)/i)?.[1] ?? '';
  const quoted = [...line.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const items = (quoted.length ? quoted : line.split(/[,\s]+/)).filter((x) => x && x.toLowerCase() !== 'none');
  return items.length ? items : null;
};
/** `read:org` is also satisfied by the scopes that include it. */
const SATISFIED_BY = { 'read:org': ['read:org', 'write:org', 'admin:org'] };
const hasScope = (scopes, need) => (SATISFIED_BY[need] ?? [need]).some((x) => scopes.includes(x));

/**
 * Every check, with a stable `id` for tools that read `eminzo doctor --json` (node, sqlite, git, gh, path, adapters, repository,
 * engine, setup and the ids added since), and the state of the repository of `cwd` (null outside a repository). `results` keeps its
 * shape (`level` is ok, warn or fail); `report` is the additive part: each check's `status` (ok, warn, error or info), `group`,
 * `label` and `fix` (the command that fixes it, null when ok).
 * @returns {{ results: { id: string, level: 'ok'|'warn'|'fail', name: string, detail: string, installed?: string, range?: string | null, direction?: string, suggested?: string | null }[],
 *   report: { id: string, status: 'ok'|'warn'|'error'|'info', group: string, label: string, fix: string | null }[],
 *   repository: { root: string, enabled: boolean, committedEngine: boolean, engine: string | null, engineOk: boolean | null, setup: boolean } | null }}
 */
export function checks({ version, home, env = process.env, cwd = process.cwd(), probe = probeSqlite, runProbe: run = runProbe, nodeVersion = process.versions.node, platform = process.platform, ghTimeout = 10_000 }) {
  const out = [];
  const report = [];
  const add = (id, status, name, detail, { fix, label, ...extra } = {}) => {
    const st = status === 'fail' ? 'error' : status;
    const text = clean(detail);
    out.push({ id, level: st === 'error' ? 'fail' : st === 'info' ? 'ok' : st, name, detail: text, ...extra });
    // A fix is stated, or read from the "run: <command>" a detail already carries.
    const found = fix ?? text.match(/run: (.+)$/)?.[1] ?? null;
    report.push({ id, status: st, group: groupOf(id), label: label ?? LABELS[id] ?? name, fix: st === 'ok' || st === 'info' ? null : found });
  };
  const done = (repository = null) => ({ results: out, report, repository });
  const probeEnv = { ...process.env, ...env };

  // ---- Environment ----
  const nodeOk = nodeSupported(nodeVersion);
  add('node', nodeOk ? 'ok' : 'error', 'node', nodeOk ? nodeVersion : `${nodeVersion}; the factory needs Node.js 22.13 or newer`,
    { fix: nodeOk ? undefined : `install Node.js ${MIN_NODE.replace(/\.0$/, '')} or newer (https://nodejs.org)` });

  const current = readCurrent(home);
  if (current) {
    const recorded = typeof current.node === 'string' ? current.node : '';
    const fine = recorded && existsSync(recorded);
    const supported = nodeSupported(current.nodeVersion);
    const viaPath = onPath('node', env);
    if (fine && supported) add('node_launcher', 'ok', 'launcher node', `${current.nodeVersion} at ${recorded}`);
    else if (viaPath) add('node_launcher', 'warn', 'launcher node', `${fine ? `${current.nodeVersion} at ${recorded} is older than 22.13` : `${recorded || 'the recorded node'} is gone`}; the launcher falls back to ${viaPath}`, { fix: 'eminzo install' });
    else add('node_launcher', 'error', 'launcher node', `${fine ? `${current.nodeVersion} at ${recorded} is older than 22.13` : `${recorded || 'the recorded node'} is gone`} and no node is on the PATH`, { fix: 'eminzo install' });
  }

  const sqlite = probe();
  add('sqlite', sqlite.ok ? 'ok' : 'fail', 'node:sqlite', sqlite.ok ? 'loads (the local job index)'
    : `does not load (${sqlite.error}); install Node.js 22.13 or newer and run eminzo again`);

  const git = run('git', ['--version'], { env: probeEnv, timeout: 5000 });
  add('git', git.ok ? 'ok' : 'fail', 'git', git.ok ? clean(git.stdout) : 'not found; install git');

  const gh = env.FACTORY_GH || 'gh';
  const via = env.FACTORY_GH ? ' (FACTORY_GH)' : '';
  const auth = run(gh, ['auth', 'status'], { env: probeEnv, timeout: ghTimeout });
  if (auth.timedOut) add('gh', 'fail', 'gh', `timed out after ${Math.round(ghTimeout / 1000) || '<1'} s; gh did not answer`, { fix: 'gh auth status' });
  else if (auth.missing || (!auth.ok && auth.status === null)) add('gh', 'fail', 'gh', 'not found; install the GitHub CLI (https://cli.github.com)', { fix: 'install the GitHub CLI: https://cli.github.com' });
  else {
    const ghVersion = versionOf(run(gh, ['--version'], { env: probeEnv, timeout: 5000 }).stdout);
    const who = auth.stdout.concat(auth.stderr).match(/account (\S+)/)?.[1];
    const label = `${ghVersion ? `gh ${ghVersion}` : 'gh'}${via}`;
    if (auth.ok) {
      add('gh', 'ok', 'gh', `${label}, signed in${who ? ` as ${who}` : ''}`);
      const scopes = scopesOf(auth.stdout.concat('\n', auth.stderr));
      const missing = scopes ? REQUIRED_SCOPES.filter((sc) => !hasScope(scopes, sc)) : [];
      if (!scopes) add('gh_scopes', 'info', 'gh scopes', 'the token lists no scopes (a fine-grained or SSO token); the factory needs repo and read:org');
      else if (missing.length) add('gh_scopes', 'warn', 'gh scopes', `missing ${missing.join(' and ')} (has ${scopes.join(', ') || 'none'})`, { fix: `gh auth refresh -s ${missing.join(',')}` });
      else add('gh_scopes', 'ok', 'gh scopes', REQUIRED_SCOPES.join(', '));
    } else add('gh', 'fail', 'gh', `${label}, not signed in; run: gh auth login`);
  }

  // ---- Runtimes ----
  const here = detectRuntimesSync({ home, env });
  for (const id of RUNTIME_IDS) {
    const path = findOnPath(MCP_TOOLS[id].bin, env);
    const found = here[id];
    const v = path ? versionOf(run(path, ['--version'], { env: probeEnv, timeout: 5000 }).stdout) : null;
    add(`runtime_${id}`, found ? 'ok' : 'info', RUNTIME_LABELS[id], found ? `${v ?? 'found'}${path ? '' : ' (config folder only; the command is not on the PATH)'}` : 'not found');
  }
  if (!RUNTIME_IDS.some((id) => here[id])) add('runtimes', 'warn', 'runtimes', 'neither Claude Code nor Codex was found; the factory runs inside one of them', { fix: 'install Claude Code or Codex, then run: eminzo install' });

  // ---- Install ----
  const launcher = launcherPath(home, platform);
  if (!current) add('cli_copy', 'warn', 'CLI copy', `no copy in ${tilde('.eminzo/cli')}: eminzo runs from whichever Node installed it; run: eminzo install`);
  else {
    const entry = join(cliDir(home), current.entry);
    let sha = null;
    try { sha = createHash('sha256').update(readFileSync(entry)).digest('hex'); } catch { /* missing */ }
    if (sha !== current.entrySha256) add('cli_copy', 'error', 'CLI copy', `${current.version}: the entry file is ${sha ? 'different from what was installed' : 'missing'}; run: eminzo install --force`);
    else if (current.version !== version) add('cli_copy', 'warn', 'CLI copy', `${current.version} is installed, this is ${version}; run: eminzo install`);
    else add('cli_copy', 'ok', 'CLI copy', `${current.version} in ${tilde('.eminzo/cli')}`);
  }
  if (!existsSync(launcher)) add('launcher', current ? 'error' : 'warn', 'launcher', `${tilde('.eminzo/bin/eminzo')} is missing; run: eminzo install`);
  else if (platform !== 'win32' && !executable(launcher)) add('launcher', 'error', 'launcher', `${tilde('.eminzo/bin/eminzo')} is not executable; run: eminzo install`);
  else if (platform === 'win32') add('launcher', 'ok', 'launcher', tilde('.eminzo/bin/eminzo.cmd'));
  else {
    const res = run(launcher, ['--version'], { env: probeEnv, timeout: 8000 });
    if (res.ok && versionOf(res.stdout)) add('launcher', 'ok', 'launcher', `runs eminzo ${versionOf(res.stdout)} (${tilde('.eminzo/bin/eminzo')})`);
    else add('launcher', 'error', 'launcher', `does not start: ${firstLine(res.stderr || res.stdout) || (res.timedOut ? 'timed out' : `exit ${res.status}`)}`, { fix: res.stderr.includes('needs Node') ? 'install Node.js 22.13 or newer (https://nodejs.org), then run: eminzo install' : 'eminzo install' });
  }
  // The skills and agents call `eminzo` (the MCP entries use the launcher's absolute path), so a session that cannot find it on its
  // PATH fails: nothing resolving is an error. Resolving through another copy only (an npm global) works but is the fragile setup
  // this install replaces: a warning. `path_bin` is the same check under its earlier id.
  const shell = detectShell(env);
  const found = onPath('eminzo', env);
  const lineFix = shell ? pathLine(shell) : 'eminzo install --path';
  // The block may already be in an rc file while this terminal started before it: then the fix is a new shell, not another line.
  const onPathNow = binOnPath(home, env);
  const written = onPathNow ? null : blockInRc({ home, env });
  const writtenIn = written ? (written.file.startsWith(`${home}/`) ? `~/${written.file.slice(home.length + 1)}` : written.file) : null;
  const reload = written ? `exec ${written.shell}` : null;
  for (const id of ['path', 'path_bin']) {
    const label = id === 'path' ? 'eminzo on PATH' : '~/.eminzo/bin';
    if (onPathNow) add(id, 'ok', label, `${tilde('.eminzo/bin')} is on the PATH`);
    else if (written) add(id, 'warn', label, `added to ${writtenIn}, but this terminal started before it; open a new terminal or run: ${reload}${found ? ` (until then \`eminzo\` resolves to ${found})` : ''}`, { fix: reload });
    else if (found) add(id, 'warn', id === 'path' ? 'eminzo on PATH' : '~/.eminzo/bin', `${tilde('.eminzo/bin')} is not on the PATH; the skills and agents call \`eminzo\`, which resolves to ${found} (it runs with whichever Node is active)`, { fix: lineFix });
    else add(id, id === 'path' ? 'fail' : 'error', id === 'path' ? 'eminzo on PATH' : '~/.eminzo/bin', `${tilde('.eminzo/bin')} is not on the PATH and \`eminzo\` was not found; the skills and agents call \`eminzo\`, so it must be on the PATH of the terminal where you start Claude Code or Codex`, { fix: lineFix });
  }

  const copies = [...new Map(allOnPath('eminzo', env).map((f) => [real(f), f])).entries()];
  const mine = real(launcher);
  const others = copies.filter(([r]) => r !== mine);
  if (others.length && existsSync(launcher)) {
    if (copies[0][0] !== mine && written) add('shadow', 'warn', 'other copies', `${copies[0][1]} wins only in this terminal, which started before the PATH block was added; a new terminal puts the launcher first. Uninstalling the npm copy is still recommended: \`nvm use\` in a later session puts it back in front`, { fix: 'npm uninstall -g @eminzo/factory' });
    else if (copies[0][0] !== mine) add('shadow', 'warn', 'other copies', `${copies[0][1]} comes first on the PATH and wins over the launcher; it runs with whichever Node is active`, { fix: 'npm uninstall -g @eminzo/factory' });
    else add('shadow', 'info', 'other copies', `the launcher wins; ${others.map(([, f]) => f).join(', ')} is shadowed`);
  }

  // What runs when `eminzo` is typed must not be rewritable by other users: a group- or world-writable folder or record is a warning.
  if (platform !== 'win32') {
    const loose = [binDir(home), cliDir(home), join(cliDir(home), 'current.json')].filter((f) => { try { return (statSync(f).mode & 0o022) !== 0; } catch { return false; } });
    if (loose.length) add('permissions', 'warn', 'permissions', `${loose.map((f) => tilde(f.slice(home.length + 1))).join(', ')} can be written by other users`, { fix: `chmod go-w ${loose.map((f) => tilde(f.slice(home.length + 1))).join(' ')}` });
  }

  const manifest = readInstallManifest(home);
  if (!manifest) add('adapters', 'fail', 'adapters', 'not installed; run: eminzo install');
  else if (manifest.version === PARTIAL) add('adapters', 'fail', 'adapters', 'the last install skipped files; run: eminzo install --force');
  else if (manifest.version !== version) add('adapters', 'fail', 'adapters', `installed by eminzo ${manifest.version}, this is ${version}; run: eminzo install`);
  else {
    const missing = manifest.files.filter((f) => !existsSync(join(home, f.path))).map((f) => tilde(f.path));
    const changed = manifest.files.filter((f) => existsSync(join(home, f.path)) && sha256(readFileSync(join(home, f.path), 'utf8')) !== f.sha256).map((f) => tilde(f.path));
    if (missing.length) add('adapters', 'fail', 'adapters', `missing ${missing.join(', ')}; run: eminzo install`);
    else if (changed.length) add('adapters', 'warn', 'adapters', `changed since install: ${changed.join(', ')}`, { fix: 'eminzo install --force' });
    else add('adapters', 'ok', 'adapters', `${manifest.files.length} files from eminzo ${version}`);
  }

  for (const id of RUNTIME_IDS) {
    if (!here[id]) continue;
    const { state, command } = readEntry(id, home, env, platform);
    const owned = manifest?.mcp?.[id] === true;
    const removeThenInstall = `${MCP_TOOLS[id].bin} ${MCP_TOOLS[id].remove.join(' ')}, then run: eminzo install`;
    const name = `MCP, ${RUNTIME_LABELS[id]}`;
    if (state === 'absent') add(`mcp_${id}`, 'warn', name, 'the "eminzo" MCP server is not registered; run: eminzo install');
    else if (state === 'unknown') add(`mcp_${id}`, 'info', name, 'its config could not be read');
    else if (state === 'ours') {
      if (existsSync(launcher) && (platform === 'win32' || executable(launcher))) add(`mcp_${id}`, 'ok', name, `runs ${tilde('.eminzo/bin/eminzo')}`);
      else add(`mcp_${id}`, 'error', name, `points to ${launcher}, which does not exist or is not executable; run: eminzo install`);
    } else if (state === 'legacy') {
      if (findOnPath('eminzo', env)) add(`mcp_${id}`, 'warn', name, 'runs the bare `eminzo`, which depends on the PATH and the active Node', { fix: owned ? 'eminzo install' : removeThenInstall });
      else add(`mcp_${id}`, 'error', name, 'runs the bare `eminzo`, which does not resolve on this PATH, so the server fails to start', { fix: owned ? 'eminzo install' : removeThenInstall });
    } else if (command && command.startsWith('/') && !existsSync(command)) add(`mcp_${id}`, 'warn', name, `runs ${command}, which does not exist (an entry eminzo did not register)`, { fix: removeThenInstall });
    else add(`mcp_${id}`, 'info', name, `runs ${command ?? 'another command'} (an entry eminzo did not register; left as it is)`);
  }

  // Managed tools are optional: not installed is fine, broken is a warning (a job goes on without the capability).
  const toolManifest = loadManifest();
  for (const name of Object.keys(toolManifest)) {
    const s = toolStatus(name, { home, manifest: toolManifest });
    const label = TOOL_LABELS[name] ?? name;
    if (s.ok) add(`tool_${name}`, 'ok', name, `installed v${s.version} (${tilde(`.eminzo/tools/${name}/${s.version}`)})`, { label });
    else if (s.installed) add(`tool_${name}`, 'warn', name, `broken: ${s.problem}; run: eminzo install --with ${name}`, { label });
    else add(`tool_${name}`, 'info', name, `not installed (optional; run: eminzo install --with ${name})`, { label });
  }

  // The switches, read through the engine's own resolver, each with the exact command that changes it.
  const root = repoRoot(cwd, env);
  try {
    const rows = capabilityRows({ home, env, root: root && existsSync(join(root, 'factory', 'config.json')) ? root : null, manifest: toolManifest, toolStatus });
    const IDS = { clarify: 'cap_clarify', codegraph: 'cap_code_index', engram: 'cap_memory' };
    for (const row of rows) {
      const state = `${row.enabled ? 'on' : 'off'} (${row.layer}); change: ${changeCommand(row)}`;
      if (row.enabled && row.installed === false) add(IDS[row.name], 'warn', row.label, `on (${row.layer}) but not installed, so a job goes on without it; run: eminzo install --with ${row.name}`, { label: row.label, fix: `eminzo install --with ${row.name}` });
      else add(IDS[row.name], row.enabled ? 'ok' : 'info', row.label, state, { label: row.label });
    }
  } catch (e) {
    add('cap_config', 'warn', 'capabilities', clean(String(e?.message ?? e)), { label: 'Capabilities', fix: 'fix the file named above, then run: eminzo capabilities' });
  }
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
  try {
    const legacy = legacyRepoPrices(JSON.parse(readFileSync(configFile, 'utf8')));
    if (legacy.length) add('legacy_prices', 'warn', 'model prices', `factory/config.json still has ${legacy.join(', ')}; the engine ignores them. Prices come from the engine defaults and ~/.eminzo/config.json (prices, codex_prices); remove them from the repository`, { label: 'Model prices' });
  } catch { /* an unreadable config is reported by the engine range check */ }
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

/** The terminal's width: the stream's own, else $COLUMNS, else 80. */
const columnsOf = (out, env) => out.columns || Number.parseInt(env?.COLUMNS, 10) || 80;

/** @returns {number} exit status: 1 only when a check is an error */
export function doctor({ version, home, env, cwd, json = false, out = process.stdout, nodeVersion, platform }) {
  const { results, report, repository } = checks({ version, home, env, cwd, nodeVersion, platform });
  const counts = summarize(report);
  const failed = counts.error > 0;
  if (json) {
    out.write(`${JSON.stringify({ version, ok: !failed, checks: results, repository, report: { summary: counts, checks: report } })}\n`);
  } else {
    const color = Boolean(out.isTTY) && !env?.NO_COLOR;
    out.write(`${renderDoctor({ results, report, version, home, cols: columnsOf(out, env), color, truecolor: /truecolor|24bit/i.test(env?.COLORTERM ?? '') })}\n`);
  }
  return failed ? 1 : 0;
}
