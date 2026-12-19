// Managed tools (ADR 0004): third-party tools Eminzo installs, pins and runs itself, outside the user's repositories.
// They live in ~/.eminzo/tools/<name>/<version>/ and run by absolute path, never from the PATH. Only `eminzo install`
// uses the network; a job only asks `toolPath`. The core takes fetch, spawn and the platform as arguments (tests inject them).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CLI_ROOT, CliError, tilde } from './paths.js';

const MARKER = '.eminzo-tool.json';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** A tool that could not be installed; the message says why. */
export class ToolError extends Error {}

/** The shipped manifest: tool name -> pinned version, source, integrity and entry binary. */
export function loadManifest(file = join(CLI_ROOT, 'tools', 'manifest.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** `darwin-arm64`, `linux-x64`, `win32-x64`: the keys of the manifest's platforms and assets. */
export const platformKey = (platform, arch) => `${platform}-${arch}`;

/** Where managed tools live on this machine. */
export const toolsDir = (home) => join(home, '.eminzo', 'tools');

function entryOf(spec, platform) {
  return platform === 'win32' ? spec.windowsEntry ?? spec.entry : spec.entry;
}

function specOf(manifest, name) {
  if (!Object.hasOwn(manifest, name)) throw new CliError(`unknown tool: ${name} (accepted: ${Object.keys(manifest).join(', ')})`, 2);
  return manifest[name];
}

/** `--with` value -> tool names, without repeats. */
export function parseWith(value, manifest = loadManifest()) {
  if (typeof value !== 'string' || value === '' || value.startsWith('-')) throw new CliError('--with needs a comma list of tools (for example --with codegraph,engram)', 2);
  const names = [...new Set(value.split(',').map((n) => n.trim()).filter(Boolean))];
  if (!names.length) throw new CliError('--with needs a comma list of tools (for example --with codegraph,engram)', 2);
  for (const name of names) specOf(manifest, name);
  return names;
}

/**
 * The state of one tool on disk, without touching the network.
 * @returns {{ installed: boolean, version: string | null, path: string | null, ok: boolean, problem: string | null }}
 */
export function toolStatus(name, { home, manifest = loadManifest(), platform = process.platform } = {}) {
  const spec = specOf(manifest, name);
  const dir = join(toolsDir(home), name, spec.version);
  if (!existsSync(dir)) return { installed: false, version: null, path: null, ok: false, problem: null };
  const path = join(dir, entryOf(spec, platform));
  const broken = (problem) => ({ installed: true, version: spec.version, path, ok: false, problem });
  let marker;
  try { marker = JSON.parse(readFileSync(join(dir, MARKER), 'utf8')); } catch { return broken('incomplete install (no record of its integrity)'); }
  if (marker.name !== name || marker.version !== spec.version) return broken('the install record does not match this version');
  if (!existsSync(path)) return broken(`the binary is missing (${entryOf(spec, platform)})`);
  if (marker.entrySha256 && sha256(readFileSync(path)) !== marker.entrySha256) return broken('the binary changed since it was installed (integrity check failed)');
  return { installed: true, version: spec.version, path, ok: true, problem: null };
}

/** The absolute path of the tool's binary, or null when it is not installed or broken. Never looks at the PATH. */
export function toolPath(name, options) {
  const status = toolStatus(name, options);
  return status.ok ? status.path : null;
}

const defaultSpawn = (cmd, args, options) => spawnSync(cmd, args, { encoding: 'utf8', ...options });

function run(spawn, cmd, args, options, what) {
  const res = spawn(cmd, args, options);
  if (res.error) throw new ToolError(`${what}: cannot run ${cmd} (${res.error.message})`);
  if (res.status !== 0) throw new ToolError(`${what} failed${res.stderr ? `: ${String(res.stderr).trim().split('\n').slice(-5).join(' | ')}` : ''}`);
}

async function stageRelease(name, spec, stage, { fetch, spawn, platform, arch, env }) {
  const key = platformKey(platform, arch);
  const asset = spec.assets?.[key];
  if (!asset) throw new ToolError(`${name} has no build for ${key} (available: ${Object.keys(spec.assets ?? {}).join(', ')})`);
  const url = `https://github.com/${spec.source}/releases/download/${spec.tag}/${asset.file}`;
  const res = await fetch(url);
  if (!res.ok) throw new ToolError(`downloading ${url} failed (HTTP ${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== asset.sha256) throw new ToolError(`checksum mismatch for ${asset.file}: expected ${asset.sha256}, got ${got}; nothing was unpacked`);
  const archive = join(stage, `.download-${asset.file}`);
  writeFileSync(archive, bytes);
  run(spawn, 'tar', ['-xf', archive, '-C', stage], { env }, `unpacking ${asset.file}`);
  rmSync(archive, { force: true });
  const entry = join(stage, entryOf(spec, platform));
  if (!existsSync(entry)) throw new ToolError(`${entryOf(spec, platform)} is not in the archive ${asset.file}`);
  chmodSync(entry, 0o755);
  return { entrySha256: sha256(readFileSync(entry)) };
}

function stageNpm(name, spec, stage, { shipped, spawn, platform, arch, env }) {
  const key = platformKey(platform, arch);
  if (spec.platforms && !spec.platforms.includes(key)) throw new ToolError(`${name} has no build for ${key} (available: ${spec.platforms.join(', ')})`);
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(shipped, spec.dir, file), join(stage, file));
  run(spawn, 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', stage], { env, shell: platform === 'win32' }, `npm ci for ${name}`);
  if (!existsSync(join(stage, entryOf(spec, platform)))) throw new ToolError(`${entryOf(spec, platform)} is missing after npm ci`);
  return {};
}

/**
 * Install one tool at its pinned version: stage next to the final folder, verify, rename. Anything that fails removes the stage.
 * @returns {Promise<{ name: string, version: string, outcome: 'installed' | 'present' }>}
 */
export async function installTool(name, {
  home, manifest = loadManifest(), fetch = globalThis.fetch, spawn = defaultSpawn, platform = process.platform, arch = process.arch,
  env = process.env, shipped = join(CLI_ROOT, 'tools'),
}) {
  const spec = specOf(manifest, name);
  const opts = { home, manifest, platform };
  const parent = join(toolsDir(home), name);
  if (toolStatus(name, opts).ok) {
    dropOtherVersions(parent, spec.version);
    return { name, version: spec.version, outcome: 'present' };
  }
  const final = join(parent, spec.version);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, `.stage-${spec.version}-`));
  try {
    const record = spec.kind === 'npm'
      ? stageNpm(name, spec, stage, { shipped, spawn, platform, arch, env })
      : await stageRelease(name, spec, stage, { fetch, spawn, platform, arch, env });
    writeFileSync(join(stage, MARKER), `${JSON.stringify({ name, version: spec.version, ...record }, null, 2)}\n`);
    rmSync(final, { recursive: true, force: true });
    renameSync(stage, final);
  } catch (err) {
    rmSync(stage, { recursive: true, force: true });
    tidy(parent);
    throw err instanceof ToolError ? err : new ToolError(err instanceof Error ? err.message : String(err));
  }
  dropOtherVersions(parent, spec.version);
  return { name, version: spec.version, outcome: 'installed' };
}

/** Older pinned versions are not kept: only the version this eminzo pins stays. */
function dropOtherVersions(parent, version) {
  for (const other of readdirSync(parent)) if (other !== version) rmSync(join(parent, other), { recursive: true, force: true });
}

/** Removes `parent` when nothing is left in it (a failed first install leaves no folder behind). */
function tidy(parent) {
  try { rmdirSync(parent); } catch { /* not empty */ }
}

/**
 * Install the chosen tools, one line each. A failing tool is reported and the others still run: the base install is never undone.
 * @returns {Promise<number>} 0, or 1 when any tool failed
 */
export async function installTools(names, { dryRun = false, out = process.stdout, manifest = loadManifest(), ...io }) {
  let failed = 0;
  for (const name of names) {
    const { version } = specOf(manifest, name);
    if (dryRun) {
      out.write(`would install ${name} ${version} in ${tilde('.eminzo/tools')}/${name}/${version}\n`);
      continue;
    }
    try {
      const res = await installTool(name, { ...io, manifest });
      out.write(`${name} ${version}: ${res.outcome === 'present' ? 'already installed' : 'installed'}\n`);
    } catch (err) {
      failed += 1;
      out.write(`${name} ${version}: failed (${err.message})\n`);
    }
  }
  if (failed) out.write(`eminzo: ${failed} tool(s) could not be installed; the skill and agents are installed (run eminzo install --with <tool> to retry)\n`);
  return failed ? 1 : 0;
}

/** Removes ~/.eminzo/tools and nothing else. @returns {boolean} whether there was anything to remove */
export function removeTools(home, { dryRun = false, out = process.stdout } = {}) {
  const dir = toolsDir(home);
  if (!existsSync(dir)) return false;
  out.write(`remove ${tilde('.eminzo/tools')} (the tools eminzo installed; a copy you installed yourself is not touched)\n`);
  if (!dryRun) rmSync(dir, { recursive: true, force: true });
  return true;
}
