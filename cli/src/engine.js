// `eminzo <engine command>`: runs one engine script on the repository of the current directory.
// The packaged engine runs with EMINZO_ENGINE set (it then finds its own files there and names
// commands `eminzo <name>`); the repo's data still comes from the repo. A repository that commits
// its own engine keeps running that one, exactly as `factory/bin/<command>` would. `eminzo sync`
// also runs outside an enabled repository: its state lives in ~/.eminzo. So does `eminzo status`, which reads that state.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';

import { CliError, PARTIAL, engineFolder, hasCommittedEngine, homeDir, readInstallManifest, repoRoot } from './paths.js';
import { parseRange, parseVersion, rangeDirection, satisfies, suggestedRange } from './semver.js';

/** Engine commands run by node from lib/<name>.js. */
const NODE_COMMANDS = ['job', 'gate', 'approve', 'route', 'visual', 'nudge', 'ensure-output', 'protect-tests', 'guard-tests', 'read-only-bash', 'stage-guard', 'dashboard', 'init', 'mcp', 'base', 'related', 'sync', 'status'];
/** Engine commands that are shell scripts in bin/. */
const SHELL_COMMANDS = ['setup'];
/** Commands that are a `job` subcommand: `eminzo selfcheck <id>` runs `eminzo job <id> selfcheck`, `eminzo profile <id>` runs `eminzo job <id> profile`. */
export const JOB_ALIASES = Object.freeze({
  selfcheck: (args) => [args[0], 'selfcheck', ...args.slice(1)],
  profile: (args) => [args[0], 'profile', ...args.slice(1)],
});
export const ENGINE_COMMANDS = [...NODE_COMMANDS, ...SHELL_COMMANDS, ...Object.keys(JOB_ALIASES)];

/** Signals passed on to the engine, so a hook timeout or kill that reaches eminzo also stops the engine. */
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Runs the child with the terminal's stdin/stdout/stderr (hooks read their JSON from stdin) and
 * resolves its exit status, 128+signal when it was killed. SIGKILL cannot be forwarded.
 */
function runChild(cmd, args, opts) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: 'inherit' });
    const forward = (signal) => { child.kill(signal); };
    for (const s of FORWARDED) process.on(s, forward);
    const done = () => { for (const s of FORWARDED) process.off(s, forward); };
    child.on('error', (err) => { done(); reject(new CliError(`could not start the engine: ${err.message}`)); });
    child.on('exit', (code, signal) => { done(); resolvePromise(code ?? 128 + (constants.signals[signal] ?? 0)); });
  });
}

/**
 * The machine-readable facts behind an engine range check: the installed version, the range (null when the repository has none),
 * `direction` and the range to move to. `direction` is `ok` (satisfied), `none` (no range), `invalid` (the range does not parse),
 * `repository-behind` (installed is above the range), `cli-behind` (below it) or `other` (anything else, such as a prerelease).
 */
export function engineRangeInfo(range, version) {
  const text = typeof range === 'string' ? range : null;
  let direction = 'other';
  if (text === null) direction = 'none';
  else if (!parseRange(text)) direction = 'invalid';
  else if (parseVersion(version)) direction = satisfies(version, text) ? 'ok' : rangeDirection(version, text);
  return { installed: version, range: text, direction, suggested: suggestedRange(version) };
}

/** Checks the repository's `engine` range against this CLI. Returns a warning to print, or null. */
export function checkEngineRange(config, version) {
  if (!Object.hasOwn(config, 'engine')) return `warning: factory/config.json has no "engine" range; running eminzo ${version}`;
  const range = config.engine;
  if (!parseRange(range)) {
    throw new CliError(`factory/config.json: engine: ${JSON.stringify(range)} is not a supported range (use 1.2.3, 1.2.x, 1.x, ^1.2.3, ~1.2.3 or >=1.2.3 <2.0.0)`);
  }
  if (!satisfies(version, range)) {
    const { direction, suggested } = engineRangeInfo(range, version);
    const head = `engine ${version} does not satisfy ${JSON.stringify(range)} in factory/config.json`;
    if (direction === 'repository-behind') {
      throw new CliError(`${head}: this repository pins ${JSON.stringify(range)} while eminzo ${version} is installed. `
        + `To move this repository forward, run: eminzo pin ${suggested} (it opens a pull request that changes "engine" in factory/config.json), or edit it yourself in a pull request. `
        + `Keeping ${JSON.stringify(range)} means installing eminzo ${range} on this machine, which repositories on newer ranges will refuse.`);
    }
    throw new CliError(`${head}; install a matching version (npm i -g @eminzo/factory@${range}, then: eminzo install) or change the range`);
  }
  return null;
}

/** @returns {Promise<number>} the engine's exit status */
export async function runEngine(command, args, { dist, version, env = process.env, cwd = process.cwd() }) {
  if (Object.hasOwn(JOB_ALIASES, command)) {
    if (!args.length) throw new CliError(`usage: eminzo ${command} <job-id>`, 2);
    return runEngine('job', JOB_ALIASES[command](args), { dist, version, env, cwd });
  }
  const root = repoRoot(cwd, env);
  const configFile = root ? join(root, 'factory', 'config.json') : null;
  // `eminzo sync` belongs to the computer (~/.eminzo), not to a repository: outside an enabled repo (Eminzo desktop runs it
  // from the home folder) it runs the packaged engine with no repository checks. Inside one it follows the rules below.
  if (command === 'sync' && !(configFile && existsSync(configFile))) return runPackaged(command, args, { dist, version, env, cwd });
  // `eminzo status` is a command of the machine (it reads the local index, nothing of the repository): no repository checks.
  // Inside a repository that commits an engine with bin/status, that one runs; anywhere else the packaged engine does.
  if (command === 'status') {
    const own = root ? join(root, 'factory', 'bin', 'status') : null;
    if (own && hasCommittedEngine(root) && existsSync(own)) {
      const childEnv = { ...env };
      delete childEnv.EMINZO_ENGINE;
      return runChild('sh', [own, ...args], { cwd, env: childEnv });
    }
    return runPackaged(command, args, { dist, version, env, cwd });
  }
  if (!root) throw new CliError('not inside a git repository');
  if (!existsSync(configFile)) throw new CliError('no factory in this repo; run /eminzo-factory enable (Codex: $eminzo-factory enable)');

  if (Object.hasOwn(JOB_ALIASES, command) && (!args[0] || args[0].startsWith('-'))) throw new CliError(`usage: eminzo ${command} <job-id>`, 2);
  if (hasCommittedEngine(root)) {
    let own = join(root, 'factory', 'bin', command);
    // An older committed engine has no wrapper for an alias: its job script still runs the subcommand (or says it does not know it).
    if (!existsSync(own) && Object.hasOwn(JOB_ALIASES, command)) {
      own = join(root, 'factory', 'bin', 'job');
      args = JOB_ALIASES[command](args);
    }
    if (!existsSync(own)) throw new CliError(`this repository commits its own engine, which has no factory/bin/${command}`);
    const childEnv = { ...env };
    delete childEnv.EMINZO_ENGINE;
    return runChild('sh', [own, ...args], { cwd, env: childEnv });
  }

  let config;
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch (err) {
    throw new CliError(`factory/config.json is not valid JSON (${err.message})`);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new CliError('factory/config.json must be a JSON object');
  const warning = checkEngineRange(config, version);
  // The protect-tests and guard-tests hooks' stderr is the reason Claude shows when it denies a call: keep it clean.
  if (warning && !['protect-tests', 'guard-tests', 'read-only-bash', 'stage-guard'].includes(command)) process.stderr.write(`${warning}\n`);
  return runPackaged(command, args, { dist, version, env, cwd });
}

/** Runs `command` from the packaged engine, once the installed skill and agents match it. */
function runPackaged(command, args, { dist, version, env, cwd }) {
  const installed = readInstallManifest(homeDir(env));
  if (installed && installed.version === PARTIAL) {
    throw new CliError('the last eminzo install skipped files (changed by you or not written by eminzo); run: eminzo install --force, or remove those files and run eminzo install');
  }
  if (installed && installed.version !== version) {
    throw new CliError(`the installed skill and agents are from eminzo ${installed.version}, the engine is ${version}; run: eminzo install`);
  }

  const engine = engineFolder(dist);
  const childEnv = { ...env, EMINZO_ENGINE: engine, EMINZO_VERSION: version };
  if (SHELL_COMMANDS.includes(command)) return runChild('sh', [join(engine, 'bin', command), ...args], { cwd, env: childEnv });
  if (Object.hasOwn(JOB_ALIASES, command)) return runChild(process.execPath, [join(engine, 'lib', 'job.js'), ...JOB_ALIASES[command](args)], { cwd, env: childEnv });
  return runChild(process.execPath, [join(engine, 'lib', `${command}.js`), ...args], { cwd, env: childEnv });
}
