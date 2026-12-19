// What the installer's Welcome screen says about this machine. Reuses what the install and `eminzo doctor` already do
// (the PATH lookup and config paths of mcp-register.js, `gh auth status`, `git --version`, nodeSupported) and adds the
// versions of Claude Code and Codex. Never throws; every probe runs in parallel under one total time budget, and
// whatever has not answered by then is reported as unknown.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

import { MCP_TOOLS, findOnPath } from '../mcp-register.js';
import { configDirs, RUNTIME_IDS } from '../runtimes.js';
import { nodeSupported } from '../semver.js';

export const BUDGET_MS = 2000;
const SEMVER = /\d+\.\d+\.\d+/;

/** The default probe: run a command with a timeout; { ok, stdout } or { ok: false, error }. */
function defaultRun(file, args, { env, timeout }) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { env, timeout, maxBuffer: 64 * 1024, windowsHide: true, encoding: 'utf8' }, (error, stdout) => resolve(error ? { ok: false, stdout: '', error } : { ok: true, stdout: String(stdout) }));
    } catch (error) {
      resolve({ ok: false, stdout: '', error });
    }
  });
}

/** How the files eminzo would write compare to what is there: `{ write, skipped, state }`. */
export function filesSummary(plan) {
  const n = (...actions) => plan.filter((s) => actions.includes(s.action)).length;
  const write = n('create', 'update', 'overwrite');
  const skipped = n('skip');
  const state = !plan.length ? 'unknown' : write ? (n('update', 'overwrite') || n('same') ? 'to-update' : 'new') : skipped ? 'skipped' : 'up-to-date';
  return { write, skipped, state };
}

/**
 * `onUpdate(snapshot)` is called each time a probe answers, so a slow one (gh asking the keychain) does not hold back the rest.
 * @param {{ home: string, env?: object, run?: Function, onPath?: Function, budgetMs?: number, nodeVersion?: string, onUpdate?: Function | null }} options
 * @returns {Promise<{ runtimes: Record<string, { found: boolean, version: string | null }>, git: { found: boolean, version: string | null },
 *   gh: { found: boolean, signedIn: boolean }, node: { version: string, ok: boolean } }>}
 */
export async function detectEnvironment({ home, env = process.env, run = defaultRun, onPath = findOnPath, budgetMs = BUDGET_MS, nodeVersion = process.versions.node, onUpdate = null }) {
  const timeout = Math.max(50, Math.min(1500, budgetMs));
  const result = {
    runtimes: Object.fromEntries(RUNTIME_IDS.map((id) => [id, { found: false, version: null }])),
    // null: not answered yet. It is never reported as missing before the probe has answered.
    git: { found: null, version: null },
    gh: { found: null, signedIn: false },
    complete: false,
    node: { version: nodeVersion, ok: nodeSupported(nodeVersion) },
  };
  // A probe's answer: never throws, never anything but a plain { ok, stdout, error } object.
  const ask = async (file, args) => {
    try {
      const res = await run(file, args, { env, timeout });
      return res && typeof res === 'object' ? res : { ok: false, stdout: '' };
    } catch (error) {
      return { ok: false, stdout: '', error };
    }
  };
  const version = (res) => (res.ok ? (String(res.stdout).replace(/\u001b(\][^\u0007\u001b]*(\u0007|\u001b\\)?|\[[0-?]*[ -/]*[@-~]?)/g, ' ').match(SEMVER)?.[0] ?? null) : null);
  const dirs = configDirs(home, env);
  const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };
  let over = false;
  const publish = () => { if (!over) safe(() => onUpdate?.(JSON.parse(JSON.stringify(result))), null); };

  const probes = RUNTIME_IDS.map(async (id) => {
    const bin = MCP_TOOLS[id].bin;
    const path = safe(() => onPath(bin, env), null);
    const config = safe(() => dirs[id].some((p) => existsSync(p)), false);
    result.runtimes[id].found = Boolean(path) || config;
    publish();
    if (path) result.runtimes[id].version = version(await ask(path, ['--version']));
    publish();
  });
  probes.push((async () => {
    const res = await ask('git', ['--version']);
    result.git = { found: res.ok || res.error?.code !== 'ENOENT', version: version(res) };
    publish();
  })());
  probes.push((async () => {
    const res = await ask(env.FACTORY_GH || 'gh', ['auth', 'status']);
    result.gh = { found: res.ok || res.error?.code !== 'ENOENT', signedIn: res.ok };
    publish();
  })());

  let timer;
  await Promise.race([Promise.allSettled(probes), new Promise((resolve) => { timer = setTimeout(resolve, budgetMs); timer.unref?.(); })]);
  clearTimeout(timer);
  over = true;
  result.complete = true;
  return result;
}
