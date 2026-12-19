// Managed tools (ADR 0004): third-party tools Eminzo installs, pins and runs itself, outside the user's repositories.
// They live in ~/.eminzo/tools/<name>/<version>/ and run by absolute path, never from the PATH. Only `eminzo install`
// uses the network; a job only asks `toolPath`. The core takes fetch, spawn and the platform as arguments (tests inject them).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';

import { CLI_ROOT, CliError, tilde } from './paths.js';

const MARKER = '.eminzo-tool.json';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** A tool that could not be installed; the message says why. */
export class ToolError extends Error {}

/** The shipped manifest: tool name -> pinned version, source, integrity and entry binary. */
export function loadManifest(file = join(CLI_ROOT, 'tools', 'manifest.json')) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Approximate size of each tool, for what is shown before anything is downloaded (CodeGraph is on disk; Engram is the download). */
export const TOOL_SIZES = { codegraph: '~300 MB', engram: '~8 MB' };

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
  // The record must carry the hash of the entry file (for npm, the file behind node_modules/.bin): a record without it is not trusted.
  if (typeof marker.entrySha256 !== 'string') return broken('the install record has no integrity hash (integrity check failed)');
  let actual;
  try { actual = sha256(readFileSync(realpathSync(path))); } catch { return broken(`the binary is missing (${entryOf(spec, platform)})`); }
  if (actual !== marker.entrySha256) return broken('the binary changed since it was installed (integrity check failed)');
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

const MAX_BYTES = 200 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 120_000;

/** The response body, refusing a declared or running size above `max` (it stops reading at the cap). */
async function readCapped(res, max, what) {
  const tooLarge = () => new ToolError(`${what} is too large (more than ${max} bytes); refusing`);
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > max) throw tooLarge();
  if (!res.body?.getReader) {
    const all = Buffer.from(await res.arrayBuffer());
    if (all.length > max) throw tooLarge();
    return all;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The system tar by absolute path (never the PATH), or a clear refusal. */
function tarCommand(platform, env, exists) {
  if (platform === 'win32') return win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (exists('/usr/bin/tar')) return '/usr/bin/tar';
  throw new ToolError('unpacking needs the system tar at /usr/bin/tar, which is not there; install it and run eminzo install again');
}

/** [command, leading args] to run npm: the npm next to the running node, without a shell; POSIX falls back to `npm`, Windows refuses. */
function npmCommand(platform, execPath, exists) {
  const dirs = [execPath];
  try { dirs.push(realpathSync(execPath)); } catch { /* a path that does not exist: only the first */ }
  for (const exe of dirs) {
    const cli = platform === 'win32'
      ? win32.join(win32.dirname(exe), 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : join(dirname(exe), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (exists(cli)) return [execPath, [cli]];
  }
  if (platform === 'win32') throw new ToolError('npm-cli.js was not found next to this node; reinstall Node.js with npm and run eminzo install again');
  return ['npm', []];
}

/** A progress callback that can never break an install: `onPhase('download' | 'verify' | 'unpack' | 'npm')`. */
const phaseReporter = (onPhase) => (phase) => { try { onPhase?.(phase); } catch { /* a broken display never stops an install */ } };

async function stageRelease(name, spec, stage, { fetch, spawn, platform, arch, env, exists, phase, maxBytes = MAX_BYTES, timeoutMs = FETCH_TIMEOUT_MS }) {
  const key = platformKey(platform, arch);
  const asset = spec.assets?.[key];
  if (!asset) throw new ToolError(`${name} has no build for ${key} (available: ${Object.keys(spec.assets ?? {}).join(', ')})`);
  const url = `https://github.com/${spec.source}/releases/download/${spec.tag}/${asset.file}`;
  const tar = tarCommand(platform, env, exists);
  phase('download');
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new ToolError(`downloading ${url} failed (HTTP ${res.status})`);
  if (res.url && !res.url.startsWith('https://')) throw new ToolError(`downloading ${url} ended at a URL that is not https (${res.url}); refusing`);
  const bytes = await readCapped(res, maxBytes, asset.file);
  phase('verify');
  const got = sha256(bytes);
  if (got !== asset.sha256) throw new ToolError(`checksum mismatch for ${asset.file}: expected ${asset.sha256}, got ${got}; nothing was unpacked`);
  const archive = join(stage, `.download-${asset.file}`);
  phase('unpack');
  writeFileSync(archive, bytes);
  run(spawn, tar, ['-xf', archive, ...(platform === 'win32' ? [] : ['--no-same-owner']), '-C', stage], { env }, `unpacking ${asset.file}`);
  rmSync(archive, { force: true });
  const entry = join(stage, entryOf(spec, platform));
  if (!existsSync(entry)) throw new ToolError(`${entryOf(spec, platform)} is not in the archive ${asset.file}`);
  chmodSync(entry, 0o755);
  return { entrySha256: sha256(readFileSync(entry)) };
}

function stageNpm(name, spec, stage, { shipped, spawn, platform, arch, env, execPath, exists, phase }) {
  const key = platformKey(platform, arch);
  if (spec.platforms && !spec.platforms.includes(key)) throw new ToolError(`${name} has no build for ${key} (available: ${spec.platforms.join(', ')})`);
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(join(shipped, spec.dir, file), join(stage, file));
  const [cmd, lead] = npmCommand(platform, execPath, exists);
  phase('npm');
  run(spawn, cmd, [...lead, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', stage], { env }, `npm ci for ${name}`);
  const entry = join(stage, entryOf(spec, platform));
  if (!existsSync(entry)) throw new ToolError(`${entryOf(spec, platform)} is missing after npm ci`);
  // What the lockfile cannot say: the file the entry resolves to (the shim behind node_modules/.bin) is hashed now and rechecked by doctor.
  return { entrySha256: sha256(readFileSync(realpathSync(entry))) };
}

/**
 * Install one tool at its pinned version: stage next to the final folder, verify, rename. Anything that fails removes the stage.
 * `onPhase` (optional) hears each step as it starts: `download`, `verify`, `unpack` (release tools) or `npm` (npm tools).
 * @returns {Promise<{ name: string, version: string, outcome: 'installed' | 'present' }>}
 */
export async function installTool(name, {
  home, manifest = loadManifest(), fetch = globalThis.fetch, spawn = defaultSpawn, platform = process.platform, arch = process.arch,
  env = process.env, shipped = join(CLI_ROOT, 'tools'), execPath = process.execPath, exists = existsSync, rename = renameSync, onPhase = null, ...limits
}) {
  const spec = specOf(manifest, name);
  const phase = phaseReporter(onPhase);
  const opts = { home, manifest, platform };
  const parent = join(toolsDir(home), name);
  if (toolStatus(name, opts).ok) {
    writePointer(parent, spec.version);
    dropOtherVersions(parent, spec.version);
    return { name, version: spec.version, outcome: 'present' };
  }
  const final = join(parent, spec.version);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, `.stage-${spec.version}-`));
  try {
    const record = spec.kind === 'npm'
      ? stageNpm(name, spec, stage, { shipped, spawn, platform, arch, env, execPath, exists, phase })
      : await stageRelease(name, spec, stage, { fetch, spawn, platform, arch, env, exists, phase, ...limits });
    writeFileSync(join(stage, MARKER), `${JSON.stringify({ name, version: spec.version, ...record }, null, 2)}\n`);
    putInPlace(stage, final, rename);
  } catch (err) {
    rmSync(stage, { recursive: true, force: true });
    tidy(parent);
    throw err instanceof ToolError ? err : new ToolError(err instanceof Error ? err.message : String(err));
  }
  writePointer(parent, spec.version);
  dropOtherVersions(parent, spec.version);
  return { name, version: spec.version, outcome: 'installed' };
}

/** `<tool>/current.json`: the version a job's engine must run (the engine reads it, never "the newest folder"). Atomic: written aside, then renamed. */
function writePointer(parent, version) {
  const file = join(parent, 'current.json');
  const aside = `${file}.${process.pid}.tmp`;
  writeFileSync(aside, `${JSON.stringify({ version })}\n`);
  renameSync(aside, file);
}

/** Stage -> final. An existing final folder is set aside first and restored if the new one cannot be put in place. */
function putInPlace(stage, final, rename) {
  if (!existsSync(final)) {
    rename(stage, final);
    return;
  }
  const old = `${final}.old-${Date.now()}`;
  rename(final, old);
  try {
    rename(stage, final);
  } catch (err) {
    rename(old, final);
    throw err;
  }
  rmSync(old, { recursive: true, force: true });
}

const ONE_HOUR = 3600_000;

/** Older pinned versions are not kept. A .stage- or .old- folder may belong to a concurrent install: it goes only when an hour old. */
function dropOtherVersions(parent, version) {
  for (const other of readdirSync(parent)) {
    if (other === version || other === 'current.json') continue;
    const path = join(parent, other);
    if (other.startsWith('.stage-') || other.includes('.old-')) {
      try { if (Date.now() - statSync(path).mtimeMs < ONE_HOUR) continue; } catch { continue; }
    }
    rmSync(path, { recursive: true, force: true });
  }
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
