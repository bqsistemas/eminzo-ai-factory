// The launcher: ~/.eminzo/bin/eminzo, a POSIX sh script (and eminzo.cmd on Windows) that runs the CLI copy in ~/.eminzo/cli
// with a Node that is at least 22.13, whichever Node is active in the shell (ADR 0005). It reads current.json on every run, so
// installing a new version never rewrites it; it is rewritten only when its own text changes.
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

import { writeAtomic } from './fs-atomic.js';
import { CliError } from './paths.js';

export const MIN_NODE_TEXT = '22.13';
export const binDir = (home) => join(home, '.eminzo', 'bin');
export const cliDir = (home) => join(home, '.eminzo', 'cli');
export const launcherPath = (home, platform = process.platform) => join(binDir(home), platform === 'win32' ? 'eminzo.cmd' : 'eminzo');
export const shLauncherPath = (home) => join(binDir(home), 'eminzo');

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The sh launcher. Node order: the one recorded in current.json, then `node` on the PATH; each must be 22.13 or newer. */
export function launcherScript({ cliDir: base }) {
  return String.raw`#!/bin/sh
# eminzo launcher, written by "eminzo install". Do not edit: it is rewritten when it changes (ADR 0005).
base=${shQuote(base)}
cur="$base/current.json"
field() { sed -n 's/^ *"'"$1"'": *"\(.*\)",\{0,1\} *$/\1/p' "$cur" 2>/dev/null | head -n 1; }
entry=$(field entry)
if [ -z "$entry" ]; then
  echo "eminzo: no installed version found ($cur is missing or unreadable); run: eminzo install" >&2
  exit 1
fi
case "$entry" in
  /*|*..*) echo "eminzo: the entry \"$entry\" in $cur is not inside $base; run: eminzo install --force" >&2; exit 1 ;;
esac
entry="$base/$entry"
found=
node_ok() {
  v=$("$1" -p 'process.versions.node' 2>/dev/null) || return 1
  found="$v at $1"
  case "$v" in ''|*[!0-9.]*) return 1 ;; esac
  major=${"$"}{v%%.*}; rest=${"$"}{v#*.}; minor=${"$"}{rest%%.*}
  [ "$major" -gt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -ge 13 ]; }
}
node=$(field node)
if [ -n "$node" ] && [ -x "$node" ] && node_ok "$node"; then
  :
else
  node=$(command -v node 2>/dev/null)
  if [ -z "$node" ] || ! node_ok "$node"; then
    echo "eminzo needs Node ${MIN_NODE_TEXT} or newer; found ${"$"}{found:-none}" >&2
    exit 1
  fi
fi
exec "$node" "$entry" "$@"
`;
}

/** The Windows launcher: the recorded node, then `where node`; the entry and node are baked in (it is rewritten with each install). */
export function launcherCmd({ entry, node }) {
  const check = `"%~1" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)" >nul 2>nul`;
  return [
    '@echo off',
    'rem eminzo launcher, written by "eminzo install". Do not edit (ADR 0005).',
    'setlocal',
    `set "ENTRY=${entry}"`,
    `set "NODE=${node}"`,
    'if exist "%NODE%" call :ok "%NODE%" && goto run',
    'for /f "delims=" %%N in (\'where node 2^>nul\') do (',
    '  call :ok "%%N" && (set "NODE=%%N" & goto run)',
    ')',
    `echo eminzo needs Node ${MIN_NODE_TEXT} or newer; none was found at %NODE% or on the PATH 1>&2`,
    'exit /b 1',
    ':ok',
    check,
    'exit /b %ERRORLEVEL%',
    ':run',
    '"%NODE%" "%ENTRY%" %*',
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');
}

/** Writes the launcher(s) atomically and reports what changed: `{ changed }`. `entry` and `node` are only used by the Windows one. */
export function writeLaunchers({ home, entry, node, platform = process.platform, dryRun = false }) {
  const files = [[shLauncherPath(home), launcherScript({ cliDir: cliDir(home) })]];
  if (platform === 'win32') {
    // cmd expands %VAR% and !VAR! inside the script, so a path with either cannot be written into it safely.
    const bad = [home, entry, node].find((p) => /[%!]/.test(String(p)));
    if (bad) throw new CliError(`cannot write eminzo.cmd: the path ${bad} contains % or !, which cmd would expand; use a home folder and a Node path without them`);
  }
  if (platform === 'win32') files.push([join(binDir(home), 'eminzo.cmd'), launcherCmd({ entry: win32.normalize(entry), node: win32.normalize(node) })]);
  let changed = false;
  for (const [file, text] of files) {
    if (readText(file) === text) continue;
    changed = true;
    if (!dryRun) writeAtomic(file, text, { mode: 0o755 });
  }
  return { changed };
}

function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch { return null; }
}
