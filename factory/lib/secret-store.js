// The system's secure store for the credential of each `eminzo sync` pairing, through the system's own commands and
// nothing else (no runtime dependency, no fallback file): macOS Keychain with `security`, Linux libsecret with
// `secret-tool`, Windows Credential Manager with PowerShell. The secret travels to the child ONLY on stdin: never in argv
// (other users can read a process list) and never in the child's environment. The child's stderr is never passed on:
// every failure has a fixed message, so nothing the store prints can carry the secret.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

const SERVICE = 'eminzo-sync';
const LABEL = 'Eminzo sync';
const COMMANDS = Object.freeze({ darwin: 'security', linux: 'secret-tool', win32: 'powershell.exe' });
// A key is a base URL and a workspace id; a secret, a credential of the contract. Neither may hold a character that a
// command line of `security -i` or a PowerShell literal would read as syntax.
const SAFE = /^[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{1,1024}$/; // printable ASCII without space, " ' and \

export const STORE_TIMEOUT_MS = 30000;

/** The child: stdin is `input`; the environment is this process's (which never holds the secret); killed after `timeoutMs`. */
function defaultRun(cmd, args, { input, timeoutMs = STORE_TIMEOUT_MS } = {}) {
  return spawnSync(cmd, args, { input: input ?? '', encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 });
}

/** The absolute path of `cmd` in PATH, or null. A relative entry (`.`, `node_modules/.bin`) is skipped: inside a repository it could plant a fake store. */
export function which(cmd, env = process.env) {
  for (const dir of String(env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const file = join(dir, cmd);
    try {
      if (!statSync(file).isFile()) continue;
      if (process.platform !== 'win32') accessSync(file, constants.X_OK);
      return file;
    } catch { /* not here */ }
  }
  return null;
}

const failed = (what) => new Error(what === 'read the credential'
  ? 'the secure store did not respond when asked to read the credential (is it locked, or is there no desktop session?)'
  : what === 'remove the credential'
    ? 'the secure store did not respond when asked to remove the credential'
    : `the secure store did not respond when asked to ${what}; nothing was kept`);

function checkInputs(key, secret) {
  if (!SAFE.test(String(key))) throw new Error('the secure store key has a character it cannot take');
  if (secret !== undefined && !SAFE.test(String(secret))) throw new Error('the credential has a character the secure store cannot take');
}

// --- Windows: Credential Manager through CredWrite/CredRead (cmdkey would put the secret in argv and cannot read it) ---

const PS_TYPES = `Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class EminzoCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist; public int AttributeCount;
    public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWriteW(ref CREDENTIAL c, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, int type, int flags, out IntPtr c);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static bool Write(string target, string secret) {
    byte[] b = Encoding.UTF8.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL(); c.Type = 1; c.TargetName = target; c.Persist = 2; c.UserName = "eminzo";
    c.CredentialBlobSize = b.Length; c.CredentialBlob = Marshal.AllocHGlobal(b.Length);
    try { Marshal.Copy(b, 0, c.CredentialBlob, b.Length); return CredWriteW(ref c, 0); } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDeleteW(string target, int type, int flags);
  public static bool Delete(string target) {
    if (CredDeleteW(target, 1, 0)) return true;
    return Marshal.GetLastWin32Error() == 1168; // ERROR_NOT_FOUND: nothing to delete is success
  }
  public static string Read(string target) {
    IntPtr p; if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      byte[] b = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return Encoding.UTF8.GetString(b);
    } finally { CredFree(p); }
  }
}
"@`;

/** The PowerShell arguments of a script: -EncodedCommand (UTF-16LE base64). The script never holds the secret. */
function powershellArgs(target, body) {
  const script = `$ErrorActionPreference = 'Stop'\n$target = '${target}'\n${PS_TYPES}\n${body}\n`;
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
}

/**
 * The secure store of this platform: `{ available, missing, put(key, secret), get(key), delete(key) }`. `missing` names the command
 * that was not found when `available` is false. `put` returns true or throws (a fixed message); after writing it reads the
 * secret back, so a store that said yes and kept nothing is a failure. `get` returns the secret, null when the store has
 * none for `key`, and throws (a fixed message) when the store does not answer. `delete` removes the credential of `key`
 * (a key that is not there is success), checks it is gone, and throws (a fixed message) when the store does not answer. `timeoutMs` bounds each child (the sync of a
 * job save passes the time it has left). `run`, `which` and `platform` are for tests.
 */
export function secretStore({ platform = process.platform, run: runChild = defaultRun, which: find = which, env = process.env, timeoutMs = STORE_TIMEOUT_MS } = {}) {
  const run = (cmd, args, opts = {}) => runChild(cmd, args, { ...opts, timeoutMs });
  const command = Object.hasOwn(COMMANDS, platform) ? COMMANDS[platform] : null;
  if (!command) return { available: false, missing: 'security, secret-tool or powershell.exe', put() { throw failed('save the credential'); }, get: () => null, delete() { throw failed('remove the credential'); } };
  const path = find(command, env);
  if (!path) return { available: false, missing: command, put() { throw failed('save the credential'); }, get: () => null, delete() { throw failed('remove the credential'); } };

  const ops = {
    darwin: {
      put: (key, secret) => run(path, ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a "${key}" -l "${LABEL}" -w "${secret}"\n` }),
      get: (key) => run(path, ['find-generic-password', '-s', SERVICE, '-a', key, '-w']),
      delete: (key) => run(path, ['delete-generic-password', '-s', SERVICE, '-a', key]),
    },
    linux: {
      put: (key, secret) => run(path, ['store', `--label=${LABEL}`, 'service', SERVICE, 'account', key], { input: secret }),
      get: (key) => run(path, ['lookup', 'service', SERVICE, 'account', key]),
      delete: (key) => run(path, ['clear', 'service', SERVICE, 'account', key]),
    },
    win32: {
      put: (key, secret) => run(path, powershellArgs(`${SERVICE}:${key}`, '$s = [Console]::In.ReadToEnd()\nif (-not [EminzoCred]::Write($target, $s)) { exit 1 }'), { input: secret }),
      get: (key) => run(path, powershellArgs(`${SERVICE}:${key}`, '$v = [EminzoCred]::Read($target)\nif ($null -eq $v) { exit 3 }\n[Console]::Out.Write($v)')),
      delete: (key) => run(path, powershellArgs(`${SERVICE}:${key}`, 'if (-not [EminzoCred]::Delete($target)) { exit 1 }')),
    },
  }[platform];

  // How each command says "there is no such item" (anything else that is not 0 means the store did not answer):
  // security exits 44; secret-tool exits 1 and prints nothing; the PowerShell script exits 3.
  const notFound = {
    darwin: (res) => res.status === 44,
    linux: (res) => res.status === 1 && !String(res.stderr ?? '').trim(),
    win32: (res) => res.status === 3,
  }[platform];

  const get = (key) => {
    checkInputs(key);
    let res;
    try { res = ops.get(key); } catch { throw failed('read the credential'); }
    if (!res || res.error || typeof res.status !== 'number') throw failed('read the credential');
    if (res.status !== 0) {
      if (notFound(res)) return null;
      throw failed('read the credential');
    }
    const value = String(res.stdout ?? '').replace(/\r?\n$/, '');
    return value === '' ? null : value;
  };

  return {
    available: true,
    missing: null,
    put(key, secret) {
      checkInputs(key, secret);
      let res;
      try { res = ops.put(key, secret); } catch { throw failed('save the credential'); }
      if (!res || res.error || res.status !== 0) throw failed('save the credential');
      let back;
      try { back = get(key); } catch { throw failed('save the credential'); }
      if (back !== secret) throw failed('save the credential');
      return true;
    },
    get,
    delete(key) {
      checkInputs(key);
      let res;
      try { res = ops.delete(key); } catch { throw failed('remove the credential'); }
      if (!res || res.error || typeof res.status !== 'number') throw failed('remove the credential');
      // security exits 44 and secret-tool 1 (silently) when there was nothing to remove: that is success.
      if (res.status !== 0 && !notFound(res)) throw failed('remove the credential');
      let back;
      try { back = get(key); } catch { throw failed('remove the credential'); }
      if (back !== null) throw failed('remove the credential');
      return true;
    },
  };
}
