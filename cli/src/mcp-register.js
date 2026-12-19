// `eminzo install` / `eminzo uninstall`: the "eminzo" MCP server entry in Claude Code and Codex.
//
// The entry runs the launcher by its absolute path (`~/.eminzo/bin/eminzo mcp`, ADR 0005), so it keeps working whichever Node
// is active. Only that one entry is ever added, migrated or removed, always through each tool's own command
// (`claude mcp add|remove --scope user`, `codex mcp add|remove`), so the rest of ~/.claude.json and ~/.codex/config.toml is
// never rewritten by eminzo. The current state is only read:
//   absent   no "eminzo" entry: install adds it
//   ours     "eminzo" runs the launcher by its absolute path: nothing to do
//   legacy   "eminzo" runs the bare command `eminzo mcp` (what eminzo registered before ADR 0005): install migrates it
//            to the launcher when eminzo registered it (recorded in ~/.eminzo/install.json), and leaves it otherwise
//   other    "eminzo" runs something else: the person's own entry, never touched
//   unknown  the config cannot be read: nothing is done, and the person is told
// Uninstall removes the entry only when install added it and it still runs `eminzo mcp` (either form); an entry the person
// added themselves stays. Other servers (eminzo-web, project-level ones) are never looked at.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

import { launcherPath } from './launcher.js';

export const MCP_NAME = 'eminzo';
/** The bare command eminzo registered before the launcher existed. */
export const LEGACY_COMMAND = Object.freeze(['eminzo', 'mcp']);
/** The command an entry runs: the launcher by its absolute path, then `mcp`. */
export const mcpCommand = (home, platform = process.platform) => [launcherPath(home, platform), 'mcp'];

export const MCP_TOOLS = Object.freeze({
  claude: Object.freeze({
    label: 'Claude Code',
    bin: 'claude',
    add: (command) => ['mcp', 'add', '--scope', 'user', MCP_NAME, '--', ...command],
    remove: ['mcp', 'remove', '--scope', 'user', MCP_NAME],
  }),
  codex: Object.freeze({
    label: 'Codex',
    bin: 'codex',
    add: (command) => ['mcp', 'add', MCP_NAME, '--', ...command],
    remove: ['mcp', 'remove', MCP_NAME],
  }),
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const runsMcp = (args) => Array.isArray(args) && args.length === 1 && args[0] === 'mcp';
/** ours (the launcher), legacy (the bare command) or other. */
const kind = (command, args, home, platform) => (!runsMcp(args) ? 'other' : command === launcherPath(home, platform) ? 'ours' : command === LEGACY_COMMAND[0] ? 'legacy' : 'other');
const readOrNull = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    return err.code === 'ENOENT' ? null : undefined; // undefined: exists but unreadable
  }
};

/** Where Claude Code keeps user-scope MCP servers: ~/.claude.json, or $CLAUDE_CONFIG_DIR/.claude.json. */
export const claudeConfigFile = (home, env = process.env) => join(env.CLAUDE_CONFIG_DIR || home, '.claude.json');
/** Where Codex keeps them: ~/.codex/config.toml, or $CODEX_HOME/config.toml. */
export const codexConfigFile = (home, env = process.env) => join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');

/** The state of the "eminzo" entry in Claude Code's user config. */
export const claudeEntry = (home, env = process.env, platform = process.platform) => claudeRead(home, env, platform).state;

/** The "eminzo" entry in Claude Code's user config: `{ state, command }` (command is what it runs, or null). */
export function claudeRead(home, env = process.env, platform = process.platform) {
  const text = readOrNull(claudeConfigFile(home, env));
  if (text === null) return { state: 'absent', command: null };
  if (text === undefined) return { state: 'unknown', command: null };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { state: 'unknown', command: null };
  }
  const entry = isObject(data) && isObject(data.mcpServers) ? data.mcpServers[MCP_NAME] : undefined;
  if (entry === undefined) return { state: 'absent', command: null };
  if (!isObject(entry)) return { state: 'other', command: null };
  return { state: kind(entry.command, entry.args, home, platform), command: typeof entry.command === 'string' ? entry.command : null };
}

/** Parses a TOML basic string or an array of basic strings; undefined for anything else. */
function tomlValue(text) {
  const value = text.trim();
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { return undefined; }
  }
  if (value.startsWith('[')) {
    try {
      const list = JSON.parse(value);
      return Array.isArray(list) && list.every((v) => typeof v === 'string') ? list : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The state of the "eminzo" entry in Codex's config.toml (only its own table is looked at). */
export const codexEntry = (home, env = process.env, platform = process.platform) => codexRead(home, env, platform).state;

/** The "eminzo" entry in Codex's config.toml: `{ state, command }`. */
export function codexRead(home, env = process.env, platform = process.platform) {
  const text = readOrNull(codexConfigFile(home, env));
  if (text === null) return { state: 'absent', command: null };
  if (text === undefined) return { state: 'unknown', command: null };
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*\[\s*mcp_servers\.(?:eminzo|"eminzo")\s*\]\s*(#.*)?$/.test(l));
  if (start === -1) return { state: 'absent', command: null };
  const fields = {};
  for (const line of lines.slice(start + 1)) {
    if (/^\s*\[/.test(line)) break;
    const m = line.match(/^\s*(command|args)\s*=\s*(.+?)\s*(#.*)?$/);
    if (m) fields[m[1]] = tomlValue(m[2]);
  }
  return { state: kind(fields.command, fields.args, home, platform), command: typeof fields.command === 'string' ? fields.command : null };
}

/** The absolute path of `bin` on env.PATH, or null. */
export function findOnPath(bin, env = process.env) {
  for (const dir of String(env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    try {
      accessSync(join(dir, bin), constants.X_OK);
      return join(dir, bin);
    } catch { /* not here */ }
  }
  return null;
}

const ENTRY = { claude: claudeEntry, codex: codexEntry };
/** `{ state, command }` for a tool. */
export const readEntry = (tool, home, env = process.env, platform = process.platform) => (tool === 'claude' ? claudeRead : codexRead)(home, env, platform);
/** How a command reads in a message. */
export const shown = (tool, command) => `${MCP_TOOLS[tool].bin} ${MCP_TOOLS[tool].add(command).join(' ')}`;

/**
 * What install would do for each tool: `{ tool, label, state, path, command, action }`, action being `register`, `same`,
 * `migrate` (a bare `eminzo` entry that eminzo registered), `keep` (someone else's entry), `missing` (the tool is not
 * installed) or `unreadable`. `previous` says which entries eminzo registered earlier.
 */
export function planMcp({ home, env = process.env, previous = {}, platform = process.platform }) {
  const command = mcpCommand(home, platform);
  return Object.keys(MCP_TOOLS).map((tool) => {
    const state = ENTRY[tool](home, env, platform);
    const path = findOnPath(MCP_TOOLS[tool].bin, env);
    let action;
    if (state === 'ours') action = 'same';
    else if (state === 'other' || (state === 'legacy' && previous[tool] !== true)) action = 'keep';
    else if (state === 'unknown') action = 'unreadable';
    else action = path ? (state === 'legacy' ? 'migrate' : 'register') : 'missing';
    return { tool, label: MCP_TOOLS[tool].label, state, path, command, action };
  });
}

const runTool = (path, args, env) => spawnSync(path, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
const why = (res) => (res.error ? res.error.message : String(res.stderr || res.stdout || `exit ${res.status}`).trim().split('\n').slice(-1)[0]);

/**
 * Carries out the plan: registers (or migrates) where needed, reports every tool in one line, and returns which entries
 * eminzo now owns ({ claude, codex }), counting an entry it registered earlier and that still runs `eminzo mcp`.
 */
export function registerMcp(plan, { env = process.env, dryRun = false, previous = {}, out = process.stdout, run = runTool }) {
  const owned = {};
  for (const step of plan) {
    const label = `MCP server "${MCP_NAME}" in ${step.label}`;
    const tool = MCP_TOOLS[step.tool];
    const add = () => run(step.path, tool.add(step.command), env);
    if (step.action === 'same') {
      owned[step.tool] = previous[step.tool] === true;
      continue;
    }
    // A bare entry that eminzo did not register is the person's: it stays owned by nobody.
    owned[step.tool] = false;
    if (step.action === 'keep') {
      out.write(`keep ${label} (${step.state === 'legacy' ? 'it runs the bare command `eminzo mcp` and eminzo did not register it' : 'it runs another command'}; eminzo does not change it)\n`);
    } else if (step.action === 'unreadable') {
      out.write(`skip ${label} (its config could not be read; to add it yourself: ${shown(step.tool, step.command)})\n`);
    } else if (step.action === 'missing') {
      out.write(`skip ${label} (${tool.bin} is not installed; later run: ${shown(step.tool, step.command)})\n`);
    } else if (dryRun) {
      out.write(`${step.action} ${label}: ${shown(step.tool, step.command)}\n`);
    } else if (step.action === 'migrate') {
      const removed = run(step.path, tool.remove, env);
      if (removed.error || removed.status !== 0) {
        out.write(`warning: could not migrate ${label}: ${why(removed)}; it still runs the bare \`eminzo mcp\`\n`);
        owned[step.tool] = true;
        continue;
      }
      const res = add();
      if (!res.error && res.status === 0) {
        out.write(`migrate ${label}: ${shown(step.tool, step.command)}\n`);
        owned[step.tool] = true;
      } else {
        // Never leave the person without the server: put the old entry back, and say so only when that worked.
        const back = run(step.path, tool.add(LEGACY_COMMAND), env);
        if (!back.error && back.status === 0) {
          out.write(`warning: could not migrate ${label}: ${why(res)}; the old entry was restored; run it yourself: ${shown(step.tool, step.command)}\n`);
          owned[step.tool] = true;
        } else {
          out.write(`warning: could not migrate ${label}: ${why(res)}, and the old entry could not be put back (${why(back)}); register it yourself: ${shown(step.tool, step.command)}\n`);
        }
      }
    } else {
      const res = add();
      if (!res.error && res.status === 0) {
        out.write(`register ${label}: ${shown(step.tool, step.command)}\n`);
        owned[step.tool] = true;
      } else {
        out.write(`warning: could not register ${label}: ${why(res)}; run it yourself: ${shown(step.tool, step.command)}\n`);
      }
    }
  }
  return owned;
}

/** Removes the entries eminzo registered (per `owned`) that still run `eminzo mcp`; reports each one. */
export function unregisterMcp({ home, env = process.env, owned = {}, dryRun = false, out = process.stdout, run = runTool }) {
  for (const tool of Object.keys(MCP_TOOLS)) {
    if (owned[tool] !== true) continue;
    const label = `MCP server "${MCP_NAME}" in ${MCP_TOOLS[tool].label}`;
    const state = ENTRY[tool](home, env);
    if (state !== 'ours' && state !== 'legacy') {
      if (state === 'other') out.write(`keep ${label} (changed since eminzo registered it)\n`);
      continue;
    }
    const removeCmd = `${MCP_TOOLS[tool].bin} ${MCP_TOOLS[tool].remove.join(' ')}`;
    const path = findOnPath(MCP_TOOLS[tool].bin, env);
    if (!path) {
      out.write(`keep ${label} (${MCP_TOOLS[tool].bin} is not installed; to remove it: ${removeCmd})\n`);
      continue;
    }
    if (dryRun) {
      out.write(`remove ${label}: ${removeCmd}\n`);
      continue;
    }
    const res = run(path, MCP_TOOLS[tool].remove, env);
    out.write(!res.error && res.status === 0 ? `remove ${label}: ${removeCmd}\n` : `warning: could not remove ${label}: ${why(res)}; run it yourself: ${removeCmd}\n`);
  }
}
