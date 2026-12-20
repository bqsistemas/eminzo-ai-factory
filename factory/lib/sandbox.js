// The Claude adapter of the isolation policy (isolation.js): it runs a build Bash command inside the OS write sandbox that already
// exists on the platform, never one of our own. A static reading of a shell command cannot tell where `python -c`, `rsync`, `tar`
// or a script saved in /tmp will write, so the hook rewrites the call (PreToolUse `updatedInput`) and the kernel decides: reads and
// the network stay open, writes land only where the policy says, and child processes inherit the rule. The original command text
// goes into the wrapper byte for byte as the argument of `bash -c`.
//   macOS  sandbox-exec -p '<SBPL profile>' /bin/bash -c '<command>'
//   Linux  bwrap --ro-bind / / ... /bin/bash -c '<command>'           (implemented; needs bubblewrap)
//   other  no sandbox: the caller refuses the command, it never runs unprotected. Windows is pending validation.
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** `'text'` for a POSIX shell: single quotes, and `'` written as `'\''`. */
export const shellQuote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** `"text"` for an SBPL string: `\` and `"` escaped. */
const sbplString = (text) => `"${String(text).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

export const usablePath = (path) => typeof path === 'string' && path.startsWith('/') && !/[\0\n\r]/.test(path);

/** realpath of `path`, or of its deepest existing folder with the rest appended (a file not written yet). */
export function realOr(path) {
  const full = resolve(path);
  try { return realpathSync(full); } catch { /* not there: resolve the part that is */ }
  const parent = dirname(full);
  return parent === full ? full : join(realOr(parent), basename(full));
}

/** The sandbox tool of a platform and where it is, or `{ reason }` when this platform has none (or the tool is not installed). */
export function sandboxTool(platform = process.platform, { exists = existsSync, path = process.env.PATH ?? '' } = {}) {
  if (platform === 'darwin') {
    return exists(SANDBOX_EXEC) ? { kind: 'sandbox-exec', path: SANDBOX_EXEC } : { reason: `${SANDBOX_EXEC} is not installed` };
  }
  if (platform === 'linux') {
    for (const dir of path.split(delimiter).filter(Boolean)) if (exists(join(dir, 'bwrap'))) return { kind: 'bwrap', path: join(dir, 'bwrap') };
    return { reason: 'bwrap (bubblewrap) is not installed' };
  }
  return { reason: `no OS sandbox is available on ${platform}` };
}

/**
 * The plan the wrapper applies, from an isolation policy: real paths, plus the temporary folders of this OS. `main` is the main
 * checkout: writes there are denied even when a temporary folder holds it, except the worktrees and artifacts of the policy.
 */
export function planOf(policy, main, platform = process.platform) {
  const tmp = [tmpdir(), '/tmp', '/var/tmp'].filter(existsSync).map(realOr);
  return {
    shared: [...new Set(tmp)],
    main: realOr(main),
    writable: policy.writable.filter(existsSync).map(realOr),
    files: policy.artifacts.map(realOr),
    readonly: policy.readonly.filter(existsSync).map(realOr),
    platform,
  };
}

/**
 * The SBPL profile. Everything is allowed except file writes (later rules win): writes are allowed in the shared (temporary)
 * folders, denied in the main checkout, allowed again in the job's worktrees and artifact files, and denied in the read-only files.
 */
export function sbplProfile({ shared, main, writable, files, readonly }) {
  const sub = (paths) => paths.map((p) => `(subpath ${sbplString(p)})`).join(' ');
  const lit = (paths) => paths.map((p) => `(literal ${sbplString(p)})`).join(' ');
  return [
    '(version 1)', '(allow default)', '(deny file-write*)',
    `(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") ${sub(shared)})`,
    `(deny file-write* (subpath ${sbplString(main)}))`,
    ...(writable.length || files.length ? [`(allow file-write* ${sub(writable)} ${lit(files)})`] : []),
    ...(readonly.length ? [`(deny file-write* ${lit(readonly)})`] : []),
  ].join('');
}

/** The wrapped command for `command`, or `{ deny }` when there is no sandbox for this platform or a path cannot be written safely. */
export function wrapCommand(command, plan, cwd, tool) {
  if (!tool || tool.reason) return { deny: tool?.reason ?? 'no OS sandbox is available' };
  const bad = [...plan.shared, plan.main, ...plan.writable, ...plan.files, ...plan.readonly, cwd].find((p) => !usablePath(p));
  if (bad !== undefined) return { deny: `a path the sandbox needs cannot be written safely: ${JSON.stringify(bad)}` };
  if (tool.kind === 'sandbox-exec') return { command: `${tool.path} -p ${shellQuote(sbplProfile(plan))} /bin/bash -c ${shellQuote(command)}` };
  // bwrap: a later mount covers an earlier one on the same path: root read-only, temporary folders, the main checkout read-only,
  // then what the job may write, then the files that stay read-only. Files not written yet cannot be bound (bwrap needs them to exist).
  const bind = (flag, p) => [flag, p, p];
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    ...plan.shared.flatMap((p) => bind('--bind', p)),
    ...bind('--ro-bind', plan.main),
    ...plan.writable.flatMap((p) => bind('--bind', p)),
    ...plan.files.filter((f) => existsSync(f)).flatMap((p) => bind('--bind', p)),
    ...plan.readonly.flatMap((p) => bind('--ro-bind', p)),
    '--share-net', '--die-with-parent', '--new-session', '--chdir', cwd];
  return { command: `${tool.path} ${args.map(shellQuote).join(' ')} /bin/bash -c ${shellQuote(command)}` };
}

/**
 * Whether the sandbox really works here, run before the first wrapped command of every call: a no-op command must run, and a
 * write into the main checkout must fail. `{ ok: true }` or `{ reason }`. (A sandbox that cannot start, such as one nested
 * inside another, or one that does not block, never lets a command through.)
 */
export function probe(plan, cwd, tool) {
  if (!existsSync(cwd)) return { reason: `the directory the command would run in does not exist (${cwd})` };
  const run = (command) => {
    const wrapped = wrapCommand(command, plan, cwd, tool);
    if (wrapped.deny) return { reason: wrapped.deny };
    return spawnSync('/bin/sh', ['-c', wrapped.command], { encoding: 'utf8', timeout: 10_000, cwd });
  };
  const noop = run('exit 0');
  if (noop.reason) return noop;
  if (noop.status !== 0) return { reason: `the sandbox probe could not run a command (${String(noop.stderr ?? noop.error?.message ?? '').trim().split('\n').pop() || `exit ${noop.status}`})` };
  const target = join(plan.main, `.sandbox-probe-${process.pid}-${Date.now()}`);
  const write = run(`: > ${shellQuote(target)}`);
  const leaked = existsSync(target);
  if (leaked) rmSync(target, { force: true });
  if (write.reason) return write;
  if (leaked || write.status === 0) return { reason: 'the sandbox probe wrote into the main checkout: the sandbox does not block writes' };
  return { ok: true };
}

/** The probe of this OS's sandbox for a policy, the way the build hook runs it (plan from the policy, the main checkout as cwd); the probe runs in `cwd`, as the real command will. */
export function checkSandbox(policy, main, { platform = process.platform, tool = sandboxTool(platform) } = {}) {
  return probe(planOf(policy, main, platform), main, tool);
}
