// The `eminzo` command line: engine commands, plus install/uninstall/doctor/enable/pin/show.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { nodeSupported } from './semver.js';
import { engineCommands } from './adapters.js';
import { CliError, VERSION, distDir, engineFolder, homeDir } from './paths.js';

const HELP = `eminzo ${VERSION}: the Eminzo software factory engine

Once per machine:
  eminzo install [--dry-run] [--force] [--no-mcp] [--runtimes <list>] [--with <tools>] [--no-tools] [--yes] [--path | --no-path]
                                         install the Claude Code and Codex skill and agents in your home folder,
                                         copy the CLI to ~/.eminzo/cli with a launcher in ~/.eminzo/bin (works with any Node 22.13+),
                                         and register the "eminzo" MCP server in both by that launcher's path (shows everything it does);
                                         --path adds ~/.eminzo/bin to the PATH of your shell (a marked block in its rc file);
                                         --no-path skips that; without a terminal or with --yes, nothing is written unless --path
                                         and the line to add is printed;
                                         --runtimes claude,codex limits it to those runtimes (default: both);
                                         --with codegraph,engram also installs those tools, pinned and checksum-verified, in ~/.eminzo/tools
                                         (the installer checks both tools by default; without --yes or the installer, none is installed unless asked);
                                         --yes asks nothing: every runtime found on this machine (both when none is) and both tools
                                         (--runtimes and --with choose others, --no-tools skips the tools);
                                         on a terminal, with none of those flags, a full-screen installer asks (set CI=1 for plain text)
  eminzo uninstall [--dry-run]           remove what eminzo install added, tools included (changed files and others' entries are kept)
  eminzo capabilities [on|off <names>] [--repo] [--json]
                                         the switches Clarify, CodeGraph (code index) and Engram (memory): state, installed or not and which layer
                                         (default, machine, repo) set it; on|off <clarify|codegraph|engram ...> writes ~/.eminzo/config.json,
                                         --repo writes this repository's factory/config.local.json; on needs the tool installed (eminzo install --with <tool>)
  eminzo doctor [--json]                 check node, git, gh (signed in, scopes), Claude Code and Codex, the CLI copy and launcher, the PATH,
                                         the MCP registrations, the tools and this repository; each problem comes with its fix; exit 1 on errors only

Once per repository (or /eminzo-factory enable in Claude Code, $eminzo-factory enable in Codex):
  eminzo enable [--dry-run] [--json] [--base <remote>/<branch>]
                                         open a pull request that adds factory/config.json, checks.sh and project.md
                                         (--base: start from, and configure, a branch other than the default one; remote origin)
  eminzo pin [range] [--json]            open a pull request that moves "engine" in factory/config.json to range
                                         (default: this eminzo's minor, e.g. 0.3.x); your checkout is not touched

Day to day, in Claude Code: /eminzo-factory setup | run | issue <n> | rework <n> | xs <request> | <feature>
  | approve-spec <n> | revise-spec <n> <notes>   (Codex: $eminzo-factory ...)

Engine commands (the skill and agents call these; they run on the repository of the current directory):
  eminzo job | gate | approve | route | visual | nudge | ensure-output | protect-tests | guard-tests | read-only-bash | dashboard | init | related | sync | status | setup | profile
  eminzo base [--quiet]                  do the repo's checks pass on the base branch? (PASS, FAIL or UNKNOWN; exit 0, 1, 3);
                                         progress on stderr (--quiet turns it off), the answer on stdout; Ctrl+C stops it clean
  eminzo sync login [--json]             pair this computer with a workspace of the web (sync.url; the credential goes to
                                         the system's secure store) and make it the active one; --json prints the code and
                                         the link as JSON lines
  eminzo sync use [<workspace>]          set the active workspace (its id or slug) or, without one, print it (JSON; local,
                                         no network); each job goes to the workspace active when first saved (its repository already
                                         registered or pending there) or else when first sent (registered there); never changes
  eminzo sync                            send the pending jobs of the registered repositories, each to its own workspace
                                         (never a repository that waits for approval, was declined or is switched off)
  eminzo sync status                     the pairings as JSON: the active workspace, needs_use, and per workspace active,
                                         person, revoked, pending, marked, backfill, waiting and each repository's state
  eminzo sync share [--off] <owner/name>...  ask the paired workspace for repositories (JSON); --off switches them off here
  eminzo sync --dry-run [--job <ref>]    what would leave this machine for the web, validated; sends nothing, no network
  eminzo status [--watch] [--json] [--repo <slug>] [--all] [--stale <minutes>]
                                         the jobs of every repository of this machine: what waits for you (with the next
                                         command), what runs, what a broken base holds, the checks slot; read-only, runs anywhere
  eminzo selfcheck <job-id>              the builder's check before READY (same as: eminzo job <job-id> selfcheck)

Ask Eminzo (read-only tools for Claude Code, Codex and the desktop):
  eminzo mcp [--help]                    the factory's state as an MCP server on stdin/stdout

Other:
  eminzo show roles/<role>.md | skill/<file>.md | templates/<file>   print a role, skill reference or template of the engine
  eminzo --version | help
`;

const SHOWABLE = /^(roles\/[a-z0-9-]+\.md|skill\/[a-z0-9-]+\.md|templates\/[a-z0-9-]+\.(md|json))$/;

function flags(args, allowed) {
  const unknown = args.filter((a) => !allowed.includes(a));
  if (unknown.length) throw new CliError(`unknown option: ${unknown[0]} (accepted: ${allowed.join(', ') || 'none'})`, 2);
  return Object.fromEntries(allowed.map((f) => [f, args.includes(f)]));
}

/** `--name <value>` or `--name=<value>` out of the install arguments: `{ rest, value }` (value undefined when absent). */
function takeValue(args, name) {
  const at = args.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (at < 0) return { rest: args, value: undefined };
  if (args[at] === name) {
    // A following flag is not the value: it stays in the arguments.
    if (args[at + 1] === undefined || args[at + 1].startsWith('-')) return { rest: [...args.slice(0, at), ...args.slice(at + 1)], value: '' };
    return { rest: [...args.slice(0, at), ...args.slice(at + 2)], value: args[at + 1] };
  }
  return { rest: [...args.slice(0, at), ...args.slice(at + 1)], value: args[at].slice(name.length + 1) };
}

/** `--with <tools>` out of the install arguments. */
async function takeWith(args) {
  const { rest, value } = takeValue(args, '--with');
  if (value === undefined) return { rest, tools: [] };
  const { parseWith } = await import('./tools.js');
  return { rest, tools: parseWith(value) };
}

function show(args, dist) {
  if (args.length !== 1 || !SHOWABLE.test(args[0])) throw new CliError('usage: eminzo show roles/<role>.md | skill/<file>.md | templates/<file>', 2);
  const file = join(engineFolder(dist), args[0]);
  if (!existsSync(file)) throw new CliError(`the engine has no ${args[0]}`);
  const text = readFileSync(file, 'utf8');
  // A skill reference is read by an installed session, where the engine is the eminzo command (as in the installed skills).
  process.stdout.write(args[0].startsWith('skill/') ? engineCommands(text) : text);
  return 0;
}

/** @returns {Promise<number>} exit status */
export async function main(argv, { env = process.env, cwd = process.cwd(), stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, proc = process, tui = null, exit = null, installTools: toolsInstaller = null } = {}) {
  const [command, ...args] = argv;
  try {
    if (!command || command === 'help' || command === '--help' || command === '-h') {
      process.stdout.write(HELP);
      return 0;
    }
    if (command === '--version' || command === '-v' || command === 'version') {
      process.stdout.write(`${VERSION}\n`);
      return 0;
    }
    if (!nodeSupported(process.versions.node)) throw new CliError(`eminzo needs Node.js 22.13 or newer (found ${process.versions.node})`);

    const home = homeDir(env);
    switch (command) {
      case 'install': {
        // Test-only: lets the suite skip copying the CLI into a temp HOME. Never document it for people; only this exact value counts.
        const selfInstall = env.EMINZO_TEST_ONLY_SKIP_SELF_INSTALL !== '1';
        const taken = await takeWith(args);
        let tools = taken.tools;
        const chosen = takeValue(taken.rest, '--runtimes');
        const { parseRuntimes, detectRuntimesSync, RUNTIME_IDS } = await import('./runtimes.js');
        let runtimes = chosen.value === undefined ? null : parseRuntimes(chosen.value);
        const f = flags(chosen.rest, ['--dry-run', '--force', '--no-mcp', '--no-tools', '--yes', '--path', '--no-path']);
        if (f['--path'] && f['--no-path']) throw new CliError('--path and --no-path together: pick one', 2);
        if (tools.length && f['--no-tools']) throw new CliError('--with and --no-tools together: pick one', 2);
        // On a terminal with no choice already made by a flag, the full-screen installer asks; everything else is the text install.
        const { shouldUseTui } = await import('./tui/install-tui.js');
        const wantsTui = shouldUseTui({ stdin, stdout, env, interactive: !tools.length && !runtimes && !f['--no-tools'] && !f['--dry-run'] && !f['--yes'] });
        if (wantsTui) {
          const run = tui ?? (await import('./tui/install-tui.js')).runInstallTui;
          const code = await run({ stdin, stdout, stderr, proc, env, version: VERSION, dist: distDir(env), home, mcp: !f['--no-mcp'], force: f['--force'], selfInstall, path: f['--path'] ? 'add' : f['--no-path'] ? 'skip' : null });
          // Stopped by Ctrl-C or SIGTERM: leave now, without waiting for a download or npm that is still running (its stage folder is temporary and pruned later).
          if (code === 130 || code === 143) (exit ?? process.exit)(code);
          return code;
        }
        // --yes: no questions, the defaults: every runtime found on this machine (both when none is) and both managed tools (--with picks a subset, --no-tools skips them).
        // A tool the config explicitly turned off is neither downloaded nor turned on; an absent key is the default (on).
        const yesTools = f['--yes'] && !tools.length && !f['--no-tools'];
        if (yesTools) {
          const chosen = (await import('./capabilities.js')).homeChoices(home);
          tools = Object.keys((await import('./tools.js')).loadManifest()).filter((name) => chosen[name] !== false);
        }
        if (f['--yes'] && !runtimes) {
          const found = detectRuntimesSync({ home, env });
          runtimes = RUNTIME_IDS.filter((id) => found[id]);
          if (!runtimes.length) runtimes = [...RUNTIME_IDS];
        }
        const { install } = await import('./install.js');
        const base = install({ dist: distDir(env), version: VERSION, home, env, dryRun: f['--dry-run'], force: f['--force'], mcp: !f['--no-mcp'], tools, noTools: f['--no-tools'], yes: yesTools, runtimes: runtimes ?? [...RUNTIME_IDS], out: stdout, selfInstall, path: f['--path'] ? 'add' : f['--no-path'] ? 'skip' : 'print' });
        const { applyInstallChoice } = await import('./capabilities.js');
        const choice = { yes: yesTools, noTools: f['--no-tools'], with: taken.tools, dryRun: f['--dry-run'] };
        const report = (res) => {
          if (res.action === 'refuse') stdout.write(`warning: ${res.reason}\n`);
          else if (res.action !== 'none') stdout.write(`${f['--dry-run'] ? 'would write' : res.action === 'same' ? 'keep' : 'write'} ~/.eminzo/config.json (capability switches)\n`);
        };
        if (!tools.length) { report(applyInstallChoice(home, choice)); return base; }
        // A tool that fails never undoes the base install: it is reported, and the exit status is 1 for it. One that failed is not turned on.
        const install1 = toolsInstaller ?? (await import('./tools.js')).installTools;
        let status = base;
        const installed = {};
        for (const name of tools) {
          const code = await install1([name], { home, env, dryRun: f['--dry-run'], out: stdout });
          installed[name] = code === 0;
          status = Math.max(status, code);
        }
        report(applyInstallChoice(home, { ...choice, installed }));
        return status;
      }
      case 'uninstall': {
        const f = flags(args, ['--dry-run']);
        const { uninstall } = await import('./install.js');
        return uninstall({ home, env, dryRun: f['--dry-run'] });
      }
      case 'capabilities': {
        const { capabilitiesCommand } = await import('./capabilities-cmd.js');
        return capabilitiesCommand({ args, home, env, cwd, out: stdout, err: stderr });
      }
      case 'doctor': {
        const f = flags(args, ['--json']);
        const { doctor } = await import('./doctor.js');
        return doctor({ version: VERSION, home, env, cwd, json: f['--json'] });
      }
      case 'enable': {
        const at = args.indexOf('--base');
        let base = null;
        let rest = args;
        if (at >= 0) {
          base = args[at + 1];
          if (base === undefined || base.startsWith('-')) throw new CliError('--base needs a value: --base <remote>/<branch> (for example --base origin/dev)', 2);
          rest = [...args.slice(0, at), ...args.slice(at + 2)];
        }
        const f = flags(rest, ['--dry-run', '--json']);
        const { enable } = await import('./enable.js');
        return await enable({ dist: distDir(env), version: VERSION, env, cwd, dryRun: f['--dry-run'], json: f['--json'], base });
      }
      case 'pin': {
        const rest = args.filter((a) => a !== '--json');
        const unknown = rest.find((a) => a.startsWith('-'));
        if (unknown) throw new CliError(`unknown option: ${unknown} (accepted: --json)`, 2);
        if (rest.length > 1) throw new CliError('usage: eminzo pin [range] [--json]', 2);
        const { pin } = await import('./pin.js');
        return await pin({ range: rest[0] ?? null, version: VERSION, env, cwd, json: args.includes('--json') });
      }
      case 'show':
        return show(args, distDir(env));
      default: {
        const { ENGINE_COMMANDS, runEngine } = await import('./engine.js');
        if (!ENGINE_COMMANDS.includes(command)) throw new CliError(`unknown command: ${command} (run: eminzo help)`, 2);
        return await runEngine(command, args, { dist: distDir(env), version: VERSION, env, cwd });
      }
    }
  } catch (err) {
    // With --json the caller reads stdout: any failure, expected or not, is one JSON object there too.
    if ((command === 'enable' || command === 'doctor' || command === 'pin') && args.includes('--json')) {
      const failure = { ok: false, error: err instanceof Error ? err.message : String(err) };
      if (err instanceof CliError && err.help) failure.help = err.help;
      process.stdout.write(`${JSON.stringify(failure)}\n`);
      return err instanceof CliError ? err.code : 1;
    }
    if (!(err instanceof CliError)) throw err;
    process.stderr.write(`error: ${err.message}\n${err.help ? `help: ${err.help.url}\n` : ''}`);
    return err.code;
  }
}
