// gh calls aimed at ANOTHER repository (a related one) for cross-repo tasks: bounded in time, and made as the account
// the person configured for that repository (`related_checkouts[<owner/name>].account` in factory/config.local.json).
//
// The account becomes `GH_TOKEN` in the spawn environment only, read with `gh auth token --user <account>` for each call:
// the token is never stored, never logged, never part of an argument and is removed from every error text.
// Every call is argv-only (no shell); text for GitHub always travels through `--body-file`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isRepoSlug } from './related-repos.js';
import { run } from './util.js';

export const DEFAULT_GH_TIMEOUT_MS = 30_000;

/** The time a cross-repository gh call may take. `EMINZO_GH_TIMEOUT_MS` overrides it (tests, slow networks). */
export function ghTimeoutMs(env = process.env) {
  const n = Number(env.EMINZO_GH_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_GH_TIMEOUT_MS;
}

/** The gh account configured for `repo` in `related_checkouts` (any case), or null. */
export function accountFor(config, repo) {
  const checkouts = config?.related_checkouts;
  if (!checkouts || typeof checkouts !== 'object') return null;
  const wanted = String(repo ?? '').toLowerCase();
  const key = Object.keys(checkouts).find((k) => k.toLowerCase() === wanted);
  const account = key === undefined ? null : checkouts[key]?.account;
  return typeof account === 'string' && account ? account : null;
}

const scrub = (text, secrets) => secrets.filter(Boolean).reduce((out, s) => out.split(s).join('***'), String(text ?? ''));

/**
 * Runs gh (`ctx.gh`, usually `gh` or FACTORY_GH) for `repo` and returns stdout. Throws an Error whose text never holds the
 * token: a timeout, a failed exit or a failed token lookup say what happened in one short line.
 * @param {{ gh: string, config: object, root: string }} ctx
 * @param {string | null} repo `owner/name` whose account applies (null: no account, the ambient gh login)
 * @param {string[]} args the gh arguments (the caller adds `--repo owner/name` when the command takes it)
 */
export function crossGh(ctx, repo, args, { input } = {}) {
  const timeout = ghTimeoutMs();
  const base = { cwd: ctx.root, timeout, killSignal: 'SIGKILL' };
  const account = repo ? accountFor(ctx.config, repo) : null;
  const env = { ...process.env };
  const secrets = [];
  if (account) {
    const res = run(ctx.gh, ['auth', 'token', '--user', account], base);
    const token = res.status === 0 && !res.error ? String(res.stdout).trim() : '';
    if (!token) throw new Error(`could not read the gh token of the account ${account} for ${repo}: run gh auth login for that account`);
    env.GH_TOKEN = token;
    secrets.push(token);
  }
  const res = run(ctx.gh, args, { ...base, env, ...(input === undefined ? {} : { input }) });
  if (res.error?.code === 'ETIMEDOUT' || res.signal === 'SIGKILL') {
    throw new Error(`gh ${args.slice(0, 2).join(' ')} timed out after ${Math.round(timeout / 1000)}s`);
  }
  if (res.error || res.status !== 0) {
    const why = scrub(res.stderr || res.error?.message || `exit ${res.status}`, secrets).trim().split('\n').slice(-3).join(' ');
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${why}`);
  }
  return res.stdout;
}

/** Like crossGh with a `--body-file` holding `body` (the text never reaches an argument). */
export function crossGhWithBody(ctx, repo, args, body) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-gh-'));
  try {
    const path = join(dir, 'body.md');
    writeFileSync(path, body);
    return crossGh(ctx, repo, [...args, '--body-file', path]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The repository flag pair for a validated slug: `['--repo', 'owner/name']`. Throws for anything else. */
export function repoArgs(slug) {
  if (!isRepoSlug(slug)) throw new Error(`${JSON.stringify(slug)} is not an owner/name repository`);
  return ['--repo', slug];
}
