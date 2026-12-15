// The `<remote>/<branch>` base of a factory (`base` in factory/config.json, `eminzo enable --base`), checked before it
// reaches git or gh. Only `origin` works: enable and pin push to origin and open their pull request there.
import { CliError } from './paths.js';

const FORMAT = /^([^/\s]+)\/(\S+)$/;
/** The branch names git is given: no leading dash, no `..`, only the characters of a plain ref. */
export const SAFE_REF = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

/**
 * @param {unknown} value what a person or a config gave as the base
 * @param {{ code?: number, what?: string }} [options] `code` is the exit status of the refusal (2 for a usage error), `what` names the source in the message
 * @returns {{ base: string, remote: 'origin', branch: string }}
 * @throws {CliError} when it is not `origin/<safe branch>`
 */
export function parseBaseRef(value, { code = 1, what = 'the base' } = {}) {
  const match = typeof value === 'string' ? FORMAT.exec(value) : null;
  if (!match) throw new CliError(`${what} must be "<remote>/<branch>" (for example origin/main), got ${JSON.stringify(value) ?? String(value)}`, code);
  const [, remote, branch] = match;
  if (remote !== 'origin') throw new CliError(`${what} names the remote "${remote}": only origin is supported, because the pull request is pushed to origin and opened there`, code);
  if (!SAFE_REF.test(branch) || branch.includes('..') || branch.endsWith('/') || branch.endsWith('.lock')) {
    throw new CliError(`${what} has a branch name (${JSON.stringify(branch)}) that cannot be passed safely to git`, code);
  }
  return { base: value, remote, branch };
}
