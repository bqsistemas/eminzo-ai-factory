// The agent runtimes eminzo installs for: Claude Code and Codex. Which home-relative paths belong to which, how a
// `--runtimes` value is read, and the quick check of which ones are on this machine (a binary on the PATH or a config folder).
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { CliError } from './paths.js';
import { claudeConfigFile, codexConfigFile, findOnPath, MCP_TOOLS } from './mcp-register.js';

export const RUNTIME_IDS = Object.freeze(['claude', 'codex']);
export const RUNTIME_LABELS = Object.freeze({ claude: MCP_TOOLS.claude.label, codex: MCP_TOOLS.codex.label });

/** The home-relative prefixes eminzo writes for each runtime (dist/adapters/<x> goes to ~/.<x>). */
const PREFIXES = Object.freeze({ claude: ['.claude/'], codex: ['.agents/', '.codex/'] });

/** Which runtime a home-relative path belongs to, or null. */
export const runtimeOf = (path) => RUNTIME_IDS.find((id) => PREFIXES[id].some((p) => path.startsWith(p))) ?? null;

/** `claude,codex` -> ['claude', 'codex'] (canonical order, no repeats). Throws a usage error otherwise. */
export function parseRuntimes(value) {
  const names = String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!names.length) throw new CliError('--runtimes needs a value: --runtimes claude,codex (or just one of them)', 2);
  const bad = names.find((n) => !RUNTIME_IDS.includes(n));
  if (bad) throw new CliError(`--runtimes: unknown runtime "${bad}" (accepted: ${RUNTIME_IDS.join(', ')})`, 2);
  return RUNTIME_IDS.filter((id) => names.includes(id));
}

/** Where each runtime keeps its config folder, to tell "installed once" from "never installed". */
export const configDirs = (home, env = process.env) => ({
  claude: [join(home, '.claude'), claudeConfigFile(home, env)],
  codex: [env.CODEX_HOME || join(home, '.codex'), codexConfigFile(home, env)],
});

/** Which runtimes are here: the binary is on the PATH or its config folder exists. Never throws. */
export function detectRuntimesSync({ home, env = process.env }) {
  const dirs = configDirs(home, env);
  const here = (id) => {
    try { return Boolean(findOnPath(MCP_TOOLS[id].bin, env)) || dirs[id].some((p) => existsSync(p)); } catch { return false; }
  };
  return { claude: here('claude'), codex: here('codex') };
}
