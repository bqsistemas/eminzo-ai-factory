// `eminzo install` and `eminzo uninstall`: the Claude and Codex skills and agents at user level, and the
// "eminzo" MCP server entry in both tools.
// dist/adapters/<x>/... goes to ~/.<x>/... (claude -> ~/.claude, agents -> ~/.agents, codex -> ~/.codex).
// ~/.eminzo/install.json records each file written and its hash, so a later run updates only files
// eminzo wrote and the user has not changed, and uninstall removes only those. It also records which MCP
// entries eminzo registered (mcp-register.js), so uninstall removes those and never one the person added.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { binDir, cliDir } from './launcher.js';
import { addBlock, binOnPath, detectShell, pathBlock, pathLine, rcTargets, removeAllBlocks } from './path-setup.js';
import { planMcp, registerMcp, unregisterMcp } from './mcp-register.js';
import { PARTIAL, installManifestPath, readInstallManifest, tilde } from './paths.js';
import { RUNTIME_IDS, runtimeOf } from './runtimes.js';
import { selfInstall } from './self-install.js';
import { TOOL_SIZES, removeTools } from './tools.js';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Folders install creates that uninstall may remove when they end up empty. */
const OWN_DIRS = ['.claude/skills/eminzo-factory', '.agents/skills/eminzo-factory', '.claude/skills/eminzo-product', '.agents/skills/eminzo-product', '.eminzo'];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** [home-relative path, content] for every generated adapter. */
export function adapterFiles(dist) {
  const root = join(dist, 'adapters');
  return walk(root).map((abs) => {
    const rel = relative(root, abs).split(sep).join('/');
    return [`.${rel}`, readFileSync(abs, 'utf8')];
  }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const readOrNull = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** What install would do with each file, without touching the disk. `runtimes` limits it to Claude Code and/or Codex. */
export function planInstall({ dist, home, force = false, runtimes = RUNTIME_IDS }) {
  const recorded = new Map((readInstallManifest(home)?.files ?? []).map((f) => [f.path, f.sha256]));
  const files = adapterFiles(dist).filter(([path]) => runtimes.includes(runtimeOf(path)));
  const plan = files.map(([path, content]) => {
    const current = readOrNull(join(home, path));
    if (current === null) return { path, content, action: 'create' };
    if (current === content) return { path, content, action: 'same' };
    const ours = recorded.get(path) === sha256(current);
    if (ours) return { path, content, action: 'update' };
    if (force) return { path, content, action: 'overwrite' };
    return { path, content, action: 'skip', reason: recorded.has(path) ? 'changed since eminzo installed it' : 'not written by eminzo' };
  });
  const wanted = new Set(files.map(([path]) => path));
  for (const [path, hash] of recorded) {
    if (wanted.has(path)) continue;
    if (!runtimes.includes(runtimeOf(path))) continue; // another runtime's file: not part of this run, kept as it is
    const current = readOrNull(join(home, path));
    if (current === null) continue;
    plan.push(sha256(current) === hash ? { path, action: 'remove' } : { path, action: 'keep', reason: 'changed since eminzo installed it' });
  }
  return plan;
}

/** What install puts on this machine, shown before it does anything. */
export function installHeader({ version, dryRun = false, mcp = true, tools = [], noTools = false, yes = false, runtimes = RUNTIME_IDS }) {
  const claude = runtimes.includes('claude');
  const codex = runtimes.includes('codex');
  const names = [claude && 'Claude Code', codex && 'Codex'].filter(Boolean).join(' and ');
  return [
    `eminzo ${version} ${dryRun ? 'would install' : 'installs'} in your home folder:`,
    ...(claude ? ['  - the eminzo-factory and eminzo-product skills and the factory agents for Claude Code (~/.claude/skills, ~/.claude/agents)'] : ['  - not Claude Code (--runtimes)']),
    ...(codex ? ['  - the eminzo-factory and eminzo-product skills and the factory agents for Codex (~/.agents/skills, ~/.codex/agents)'] : ['  - not Codex (--runtimes)']),
    '  - the eminzo command itself, copied to ~/.eminzo/cli with its launcher ~/.eminzo/bin/eminzo, so it works with any Node of 22.13 or newer',
    mcp
      ? `  - the "eminzo" MCP server (read-only factory tools) in ${names}`
      : '  - not the "eminzo" MCP server (--no-mcp)',
    ...(tools.length && yes
      ? [`  - the managed tools ${tools.map((t) => (TOOL_SIZES[t] ? `${t} (${TOOL_SIZES[t]})` : t)).join(', ')} (~/.eminzo/tools; --yes takes the installer's defaults, --no-tools skips them), pinned and checked against the checksums eminzo ships`]
      : tools.length ? [`  - the managed tools ${tools.join(', ')} (~/.eminzo/tools), pinned and checked against the checksums eminzo ships`] : []),
    ...(noTools ? ['  - not the managed tools (--no-tools)'] : []),
    'Only eminzo\'s own files and its "eminzo" MCP entry are added or updated; nothing else is changed.',
    '',
  ].join('\n');
}

/** @returns {number} exit status: 1 when a file was skipped */
export function install({ dist, version, home, dryRun = false, force = false, mcp = true, tools = [], noTools = false, yes = false, runtimes = RUNTIME_IDS, env = process.env, out = process.stdout, self = {}, path = 'print', selfInstall: copyCli = true }) {
  out.write(installHeader({ version, dryRun, mcp, tools, noTools, yes, runtimes }));
  // The CLI copy and its launcher come first: the MCP entries below run the launcher by its absolute path.
  // `selfInstall: false` is for tests that do not cover the copy; the CLI never passes it (main.js), so `eminzo install` always copies.
  const cli = copyCli ? selfInstall({ home, dist, version, force, dryRun, ...self }) : { action: 'same' };
  if (cli.action !== 'same') out.write(`${dryRun ? 'would ' : ''}${cli.action} ${tilde(`.eminzo/cli/${version}`)} and ${tilde('.eminzo/bin/eminzo')} (node ${cli.node})\n`);
  const plan = planInstall({ dist, home, force, runtimes });
  for (const step of plan) {
    if (step.action === 'same') continue;
    out.write(`${step.action} ${tilde(step.path)}${step.reason ? ` (${step.reason})` : ''}\n`);
  }
  const skipped = plan.filter((s) => s.action === 'skip');
  const changed = plan.filter((s) => ['create', 'update', 'overwrite', 'remove'].includes(s.action));
  const previous = readInstallManifest(home)?.mcp ?? {};
  const mcpPlan = mcp ? planMcp({ home, env, previous }).filter((s) => runtimes.includes(s.tool)) : [];
  if (dryRun) {
    registerMcp(mcpPlan, { env, dryRun: true, previous, out });
    pathStep({ home, env, mode: path, dryRun: true, out });
    out.write(`dry run: ${changed.length} file(s) would change; nothing was written\n`);
    return 0;
  }
  for (const step of plan) {
    const file = join(home, step.path);
    if (['create', 'update', 'overwrite'].includes(step.action)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, step.content);
    } else if (step.action === 'remove') {
      rmSync(file, { force: true });
    }
  }
  // Files written now are recorded with their new hash; files skipped or kept keep their earlier
  // record (so a later run still knows they were eminzo's). A run that skipped a file is partial:
  // the stale file may call commands this engine no longer has, so engine commands refuse until a full install.
  const recorded = new Map((readInstallManifest(home)?.files ?? []).map((f) => [f.path, f.sha256]));
  const written = plan.filter((s) => ['create', 'update', 'overwrite', 'same'].includes(s.action));
  const held = plan.filter((s) => ['skip', 'keep'].includes(s.action) && recorded.has(s.path));
  // What an earlier run recorded for a runtime this run did not touch stays recorded (and its MCP entry stays owned).
  const other = [...recorded].filter(([path]) => !runtimes.includes(runtimeOf(path))).map(([path, hash]) => ({ path, sha256: hash }));
  // A run for some runtimes cannot vouch for the others: if files of a runtime it did not cover were left partial or by an older eminzo, the install stays partial.
  const before = readInstallManifest(home);
  const leftBehind = other.length > 0 && Boolean(before) && (before.version === PARTIAL || before.version !== version);
  const registered = mcp ? registerMcp(mcpPlan, { env, previous, out }) : previous;
  const owned = Object.fromEntries(RUNTIME_IDS.map((id) => [id, runtimes.includes(id) ? registered[id] : previous[id]]));
  const manifest = {
    version: skipped.length || leftBehind ? PARTIAL : version,
    files: [...written.map((s) => ({ path: s.path, sha256: sha256(s.content) })), ...held.map((s) => ({ path: s.path, sha256: recorded.get(s.path) })), ...other],
    mcp: { claude: owned.claude === true, codex: owned.codex === true },
  };
  mkdirSync(dirname(installManifestPath(home)), { recursive: true });
  writeFileSync(installManifestPath(home), `${JSON.stringify(manifest, null, 2)}\n`);
  if (!changed.length && !skipped.length) out.write(`eminzo ${version}: skill and agents are up to date\n`);
  else out.write(`eminzo ${version}: ${written.length} file(s) installed${skipped.length ? `, ${skipped.length} skipped (run eminzo install --force to overwrite them)` : ''}\n`);
  pathStep({ home, env, mode: path, dryRun: false, out });
  return skipped.length ? 1 : 0;
}

const tildeAt = (file, home) => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);

export const newTerminalHint = (shell) => `Open a new terminal${shell ? ` (or run: exec ${shell})` : ''} so \`eminzo\` resolves to ~/.eminzo/bin`;

/**
 * ~/.eminzo/bin on the PATH. `add` writes the marked block in the rc file of the person's shell; `print` (no terminal, --yes)
 * writes nothing and prints the exact line when the folder is not on the PATH; `skip` (--no-path) does neither.
 */
export function pathStep({ home, env, mode, dryRun, out }) {
  if (mode === 'skip') return;
  const shell = detectShell(env);
  if (mode === 'add') {
    const files = rcTargets({ shell, home, env });
    if (!files.length) {
      out.write(`skip PATH: your shell is not zsh, bash or fish; add ${tilde('.eminzo/bin')} to your PATH yourself: ${pathLine(shell)}\n`);
      return;
    }
    for (const file of files) {
      if (dryRun) { out.write(`would add the PATH block to ${tildeAt(file, home)}\n`); continue; }
      const res = addBlock(file, pathBlock(shell));
      if (res.action === 'refuse') { out.write(`warning: ${tildeAt(file, home)} was left as it is: ${res.reason}\n`); continue; }
      out.write(`${res.action === 'same' ? 'keep' : 'add'} ${tildeAt(file, home)} (PATH block for ${tilde('.eminzo/bin')}${res.action === 'same' ? ', already there' : ''})\n`);
    }
    if (!dryRun) out.write(`${newTerminalHint(shell)}\n`);
    return;
  }
  if (binOnPath(home, env)) return;
  const file = rcTargets({ shell, home, env })[0];
  out.write(`${tilde('.eminzo/bin')} is not on your PATH. Add this line to ${file ? tildeAt(file, home) : 'your shell profile'}:\n  ${pathLine(shell)}\nor let eminzo do it: eminzo install --path\n`);
}

/** @returns {number} exit status */
export function uninstall({ home, dryRun = false, env = process.env, out = process.stdout, rm = rmSync }) {
  const manifest = readInstallManifest(home);
  const hadTools = removeTools(home, { dryRun, out });
  const hadCli = removeCli(home, { dryRun, out, rm });
  const { removed: rcs, refused } = removeAllBlocks({ home, env, dryRun });
  for (const file of rcs) out.write(`remove the PATH block from ${tildeAt(file, home)}\n`);
  for (const { file, reason } of refused) out.write(`warning: ${tildeAt(file, home)} was left as it is: ${reason}\n`);
  if (!manifest) {
    out.write(hadTools || hadCli || rcs.length ? `${dryRun ? 'dry run: nothing was removed' : 'eminzo: the CLI copy and managed tools removed'}\n` : 'nothing to remove: eminzo has not installed anything here\n');
    return 0;
  }
  unregisterMcp({ home, env, owned: manifest.mcp ?? {}, dryRun, out });
  for (const { path, sha256: hash } of manifest.files) {
    const current = readOrNull(join(home, path));
    if (current === null) continue;
    if (sha256(current) !== hash) {
      out.write(`keep ${tilde(path)} (changed since eminzo installed it)\n`);
      continue;
    }
    out.write(`remove ${tilde(path)}\n`);
    if (!dryRun) rmSync(join(home, path), { force: true });
  }
  if (dryRun) {
    out.write('dry run: nothing was removed\n');
    return 0;
  }
  rmSync(installManifestPath(home), { force: true });
  for (const dir of OWN_DIRS) {
    try {
      if (existsSync(join(home, dir))) rmdirSync(join(home, dir));
    } catch { /* not empty: something else lives there */ }
  }
  out.write('eminzo: skill and agents removed\n');
  return 0;
}

/** Removes the CLI copy and the launcher (~/.eminzo/cli and ~/.eminzo/bin); the person's data in ~/.eminzo stays. @returns {boolean} whether there was anything */
function removeCli(home, { dryRun, out, rm = rmSync }) {
  let any = false;
  for (const [dir, label] of [[cliDir(home), '.eminzo/cli'], [binDir(home), '.eminzo/bin']]) {
    if (!existsSync(dir)) continue;
    any = true;
    out.write(`remove ${tilde(label)}\n`);
    try {
      if (!dryRun) rm(dir, { recursive: true, force: true });
    } catch (err) {
      // A folder that cannot be removed (in use, no permission) never stops the rest of the uninstall.
      out.write(`warning: could not remove ${tilde(label)}: ${err.message}; remove it yourself: rm -rf ${dir}\n`);
    }
  }
  return any;
}
