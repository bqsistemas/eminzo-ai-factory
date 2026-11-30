// factory/bin/related: how each related repository of `related_repos` is checked out on this machine, as JSON:
// `{ repo, name, description, state: ok|mismatch|missing, path }`, plus `factory: installed|not-installed` when `state` is `ok`.
// Read-only: it runs `git rev-parse --is-inside-work-tree` and `git remote get-url <remote>` in the folders of the
// personal `related_checkouts`, without a shell, and never prints a remote (it can hold a token). No network, no gh.
import { statSync } from 'node:fs';
import { join } from 'node:path';

import { mainRepoSlug, relatedNames, remoteSlug, validRelatedRepos } from './related-repos.js';
import { Usage, effectiveConfig, factoryRoot, isMain, run, runCli } from './util.js';

const GIT_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];

function gitEnv() {
  const env = { ...process.env };
  for (const name of GIT_VARS) delete env[name];
  return env;
}

// Bounded: the desktop runs this in its main process, and a checkout on a stalled mount or a hung git must not block it.
const DEFAULT_GIT_TIMEOUT_MS = 3000;
const gitTimeout = () => {
  const n = Number(process.env.EMINZO_GIT_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_GIT_TIMEOUT_MS;
};
const git = (path, args) => run('git', ['-C', path, ...args], { env: gitEnv(), timeout: gitTimeout(), killSignal: 'SIGKILL' });

/**
 * `ok`: a git checkout with a remote whose URL is `repo`; `mismatch`: a checkout with no such remote; `missing`: no
 * checkout, a path that is not a folder, a folder that is not a git work tree, or a git call that takes longer than
 * 3 seconds (EMINZO_GIT_TIMEOUT_MS). `path` is null unless `ok`.
 * @returns {{ state: 'ok' | 'mismatch' | 'missing', path: string | null }}
 */
export function checkoutState(repo, checkouts) {
  const wanted = repo.toLowerCase();
  const key = checkouts && typeof checkouts === 'object' ? Object.keys(checkouts).find((k) => k.toLowerCase() === wanted) : undefined;
  const path = key === undefined ? null : checkouts[key]?.path;
  const missing = { state: 'missing', path: null };
  if (typeof path !== 'string') return missing;
  try {
    if (!statSync(path).isDirectory()) return missing;
  } catch {
    return missing;
  }
  const inside = git(path, ['rev-parse', '--is-inside-work-tree']);
  if (inside.error || inside.status !== 0 || inside.stdout.trim() !== 'true') return missing;
  return remoteFor(path, repo) === null ? { state: 'mismatch', path: null } : { state: 'ok', path };
}

/**
 * The name of the remote of the checkout at `path` whose URL is `repo` (`owner/name`, any case), or null: that remote is what
 * identifies the checkout and is the one a job fetches from, branches off and pushes to, whatever it is called. Read-only; the
 * first match in `git remote` order (alphabetical) wins.
 */
export function remoteFor(path, repo) {
  const wanted = String(repo).toLowerCase();
  const names = git(path, ['remote']);
  if (names.error || names.status !== 0) return null;
  for (const name of names.stdout.split('\n').map((n) => n.trim()).filter(Boolean)) {
    const url = git(path, ['remote', 'get-url', name]);
    const slug = url.error || url.status !== 0 ? null : remoteSlug(url.stdout.trim());
    if (slug !== null && slug.toLowerCase() === wanted) return name;
  }
  return null;
}

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

/**
 * Whether the checkout at `path` has a factory: `factory/config.json` or `factory/.manifest.json` and no
 * `factory/.installing` (the rule the desktop uses to detect a factory).
 * @returns {'installed' | 'not-installed'}
 */
export function factoryStatus(path) {
  if (isFile(join(path, 'factory/.installing'))) return 'not-installed';
  return isFile(join(path, 'factory/.manifest.json')) || isFile(join(path, 'factory/config.json')) ? 'installed' : 'not-installed';
}

/** One entry per valid `related_repos` of the effective config, in file order. */
export function relatedRepos(config) {
  const entries = validRelatedRepos(config);
  const main = mainRepoSlug(config);
  const names = relatedNames(entries.map((e) => e.repo), main ? main.slice(main.indexOf('/') + 1) : null);
  return entries.map((e, i) => {
    const checkout = checkoutState(e.repo, config.related_checkouts);
    return { repo: e.repo, name: names[i], description: e.description, ...checkout, ...(checkout.state === 'ok' ? { factory: factoryStatus(checkout.path) } : {}) };
  });
}

export function main(args) {
  if (args.length) throw new Usage('related');
  const { config } = effectiveConfig(factoryRoot());
  process.stdout.write(`${JSON.stringify(relatedRepos(config))}\n`);
  return 0;
}

if (isMain(import.meta.url)) runCli(main);
