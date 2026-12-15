// `eminzo pin [range]`: opens a pull request that sets "engine" in factory/config.json to `range`
// (default: this eminzo's minor, e.g. 0.3.x). The person's checkout is never touched: the commit is
// built with git plumbing (a temporary index) on top of origin/<base branch> and pushed by sha,
// so no checkout, branch switch or stash is needed. The base branch is the one of `base` in this checkout's
// factory/config.json (the file the engine reads), else the default branch of origin. It never merges.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseBaseRef } from './base-ref.js';
import { gitHelp, helpLocale } from './git-help.js';
import { normalizeGithubRemote } from './installer/remote.js';
import { CliError, hasCommittedEngine } from './paths.js';
import { parseRange, satisfies, suggestedRange } from './semver.js';

const README_URL = 'https://github.com/bqsistemas/eminzo-ai-factory/tree/main/cli#updating-eminzo';
const CONFIG = 'factory/config.json';
const firstLine = (s) => String(s ?? '').trim().split('\n')[0] ?? '';

/** The config text with the value of "engine" replaced by `range`, touching nothing else. Throws CliError when it cannot be done safely. */
export function pinnedConfigText(text, range) {
  let config;
  try { config = JSON.parse(text); } catch (err) { throw new CliError(`${CONFIG} is not valid JSON (${err.message})`); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new CliError(`${CONFIG} must be a JSON object`);
  if (typeof config.engine !== 'string') throw new CliError(`${CONFIG} has no "engine" value to change; add "engine": ${JSON.stringify(range)} in a pull request`);
  const re = /"engine"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g;
  let hit = null;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (JSON.parse(`"${m[2]}"`) === config.engine) { hit = m; break; }
  }
  if (!hit) throw new CliError(`could not find the "engine" value in ${CONFIG}; edit it yourself in a pull request`);
  const next = `${text.slice(0, hit.index)}"engine"${hit[1]}${JSON.stringify(range)}${text.slice(hit.index + hit[0].length)}`;
  let parsed;
  try { parsed = JSON.parse(next); } catch { throw new CliError(`the new ${CONFIG} would not be valid JSON; edit it yourself in a pull request`); }
  const { engine: _a, ...before } = config;
  const { engine: _b, ...after } = parsed;
  if (parsed.engine !== range || JSON.stringify(before) !== JSON.stringify(after)) {
    throw new CliError(`could not change only "engine" in ${CONFIG}; edit it yourself in a pull request`);
  }
  return next;
}

function prBody({ version, previous, range }) {
  return [
    `Moves the engine range in \`${CONFIG}\` from \`${previous}\` to \`${range}\` (opened with \`eminzo pin\` by a person running eminzo ${version}).`,
    '',
    'Only the value of `"engine"` changes. Everyone who runs the factory in this repository then needs an eminzo that matches the new range (`npm i -g @eminzo/factory`, then `eminzo install`).',
    '',
    `More: ${README_URL}`,
    '',
    'A person should review and merge this pull request; the factory does not.',
    '',
  ].join('\n');
}

/** The branch of `base` in <root>/factory/config.json, or null when the checkout has no such file. Throws CliError when the file has no usable base. */
function configuredBranch(root) {
  const file = join(root, CONFIG);
  if (!existsSync(file)) return null;
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new CliError(`${CONFIG} is not valid JSON (${err.message}); fix it before pinning`); }
  return parseBaseRef(config?.base, { what: `"base" in ${CONFIG}` }).branch;
}

/** @returns {Promise<number>} exit status */
export async function pin({ range, version, env = process.env, cwd = process.cwd(), json = false, out = process.stdout }) {
  const gh = env.FACTORY_GH || 'gh';
  let root = cwd;
  const run = (cmd, args, opts = {}) => {
    const res = spawnSync(cmd, args, { cwd: root, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
    return { code: res.error ? 1 : res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr || res.error?.message || '' };
  };
  const git = (...args) => run('git', args);
  const must = (res, what) => {
    if (res.code !== 0) throw new CliError(`${what} failed: ${firstLine(res.stderr) || firstLine(res.stdout) || `exit ${res.code}`}`, 1, gitHelp(res.stderr, helpLocale(env)));
    return res;
  };

  const wanted = range?.trim() || suggestedRange(version);
  if (!parseRange(wanted)) {
    throw new CliError(`${JSON.stringify(wanted)} is not a supported engine range (use 1.2.3, 1.2.x, 1.x, ^1.2.3, ~1.2.3 or >=1.2.3 <2.0.0)`, 2);
  }
  if (!satisfies(version, wanted)) {
    throw new CliError(`eminzo ${version} does not satisfy ${JSON.stringify(wanted)}: pin a range the installed eminzo matches (for example ${suggestedRange(version)}), because the repository would refuse to run on it`, 2);
  }
  const top = run('git', ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) throw new CliError('not inside a git repository');
  root = top.stdout.trim();
  if (run(gh, ['auth', 'status']).code !== 0) throw new CliError('the GitHub CLI is not signed in: run gh auth login, then eminzo pin again');

  // The branch the pull request goes to: `base` of the checkout's own factory/config.json (what the engine reads), else the default branch.
  let baseBranch = configuredBranch(root);
  if (!baseBranch) {
    const symbolic = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
    baseBranch = symbolic.code === 0 ? firstLine(symbolic.stdout).replace(/^origin\//, '') || null : null;
  }
  if (!baseBranch) {
    const view = run(gh, ['repo', 'view', '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name']);
    baseBranch = view.code === 0 ? firstLine(view.stdout) || null : null;
  }
  if (!baseBranch) throw new CliError('the default branch of origin is unknown (no origin/HEAD and gh could not tell). Run "git remote set-head origin --auto" and try again.');
  const remote = git('config', '--get', 'remote.origin.url');
  const repoUrl = remote.code === 0 ? normalizeGithubRemote(firstLine(remote.stdout)) : null;
  if (!repoUrl) throw new CliError('origin is not a GitHub repository');
  const slug = repoUrl.replace('https://github.com/', '');

  // FETCH_HEAD is what the fetch just brought, whatever refspec the remote is configured with.
  must(git('fetch', '-q', 'origin', baseBranch), `git fetch origin ${baseBranch}`);
  const baseSha = firstLine(must(git('rev-parse', '--verify', 'FETCH_HEAD^{commit}'), 'git rev-parse FETCH_HEAD').stdout);
  const base = `origin/${baseBranch}`;
  const shown = git('show', `${baseSha}:${CONFIG}`);
  if (shown.code !== 0) throw new CliError(`${base} has no ${CONFIG}: the factory is not enabled there; run eminzo enable first`);
  if (hasCommittedEngine(root)) throw new CliError('this repository commits its own factory engine, so its engine range is not used; there is nothing to pin');
  const previous = (() => { try { return JSON.parse(shown.stdout)?.engine ?? null; } catch { return null; } })();
  if (previous === wanted) throw new CliError(`"engine" in ${CONFIG} is already ${JSON.stringify(wanted)} on ${base}: nothing to change`);
  const next = pinnedConfigText(shown.stdout, wanted);

  const branch = `chore/pin-engine-${wanted.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')}`;
  let taken = git('show-ref', '--verify', '--quiet', `refs/heads/${branch}`).code === 0;
  if (!taken) {
    const remoteBranch = git('ls-remote', '--exit-code', '--heads', 'origin', branch);
    if (remoteBranch.code !== 0 && remoteBranch.code !== 2) must(remoteBranch, 'git ls-remote origin');
    taken = remoteBranch.code === 0;
  }
  if (taken) throw new CliError(`the branch ${branch} already exists (here or on origin); merge or close its pull request, delete the branch, then run eminzo pin again`);

  // A commit on top of the base built in a throwaway index: the checkout, its index and its branch stay as they are.
  const tmp = mkdtempSync(join(tmpdir(), 'eminzo-pin-'));
  let sha;
  try {
    const indexEnv = { ...env, GIT_INDEX_FILE: join(tmp, 'index') };
    const idx = (args, opts = {}) => run('git', args, { env: indexEnv, ...opts });
    must(idx(['read-tree', baseSha]), 'git read-tree');
    const mode = firstLine(git('ls-tree', baseSha, '--', CONFIG).stdout).split(/\s+/)[0] || '100644';
    const file = join(tmp, 'config.json');
    writeFileSync(file, next);
    const blob = firstLine(must(git('hash-object', '-w', file), 'git hash-object').stdout);
    must(idx(['update-index', '--add', '--cacheinfo', `${mode},${blob},${CONFIG}`]), 'git update-index');
    const tree = firstLine(must(idx(['write-tree']), 'git write-tree').stdout);
    sha = firstLine(must(git('commit-tree', tree, '-p', baseSha, '-m', `chore(factory): move the engine range to ${wanted}`), 'git commit-tree').stdout);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const pushed = git('push', '-q', 'origin', `${sha}:refs/heads/${branch}`);
  if (pushed.code !== 0) throw new CliError(`git push origin ${branch} failed: ${firstLine(pushed.stderr) || `exit ${pushed.code}`}`, 1, gitHelp(pushed.stderr, helpLocale(env)));
  const pr = run(gh, ['pr', 'create', '--repo', slug, '--base', baseBranch, '--head', branch,
    '--title', `chore(factory): move the engine range to ${wanted}`, '--body', prBody({ version, previous, range: wanted })]);
  if (pr.code !== 0) {
    throw new CliError(`gh pr create failed: ${firstLine(pr.stderr) || `exit ${pr.code}`}. The branch ${branch} is pushed: `
      + `open the pull request with: gh pr create --repo ${slug} --base ${baseBranch} --head ${branch} --fill`);
  }
  const url = pr.stdout.split('\n').map((l) => l.trim()).filter((l) => /^https:\/\/\S+$/.test(l)).at(-1) ?? null;
  if (json) out.write(`${JSON.stringify({ ok: true, pr_url: url, branch, range: wanted, previous })}\n`);
  else out.write(`${url ?? firstLine(pr.stdout)}\nA person should review and merge it; then pull ${baseBranch}.\n`);
  return 0;
}
