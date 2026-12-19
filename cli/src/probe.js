// Bounded probes of the machine: run a fixed command with a timeout, no shell, and read its answer. Shared by `eminzo doctor`
// (synchronous) and the installer's environment check (tui/detect.js, asynchronous, same version parsing).
import { spawnSync } from 'node:child_process';

const SEMVER = /\d+\.\d+\.\d+/;
const ESCAPES = /\u001b(\][^\u0007\u001b]*(\u0007|\u001b\\)?|\[[0-?]*[ -/]*[@-~]?)/g;

/** The first x.y.z in a program's output (escape sequences ignored), or null. */
export const versionOf = (text) => String(text ?? '').replace(ESCAPES, ' ').match(SEMVER)?.[0] ?? null;

/**
 * Runs `file args` and answers `{ ok, status, stdout, stderr, missing }`. Never throws: a program that is not there is
 * `missing`, one that outlives `timeout` ms is killed and is not ok.
 */
export function runProbe(file, args, { env = process.env, timeout = 5000, cwd } = {}) {
  const res = spawnSync(file, args, { env, cwd, encoding: 'utf8', timeout, maxBuffer: 256 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
    missing: res.error?.code === 'ENOENT',
    timedOut: res.error?.code === 'ETIMEDOUT',
  };
}
