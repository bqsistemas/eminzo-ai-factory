// The organization source of guidance: a team key `org_guidance` in factory/config.json names a repository of standards, a
// tag or commit of it and the folders to read. Every laptop reads the same version, because a branch name is refused.
//
// Pure parts: `orgGuidanceProblems`, `orgCloneUrl`, `orgCacheDir`.
// Thin I/O part: `resolveOrg` (a bare clone under <home>/.eminzo/org/<owner>__<name>, the ref fetched only when it is missing).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './util.js';

const SLUG = /^[\w.-]+\/[\w.-]+$/;
const SHA = /^[0-9a-f]{40}$/i;
const REF = /^\w[\w./+-]*$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Why the `org_guidance` key of a team config is not valid, one sentence each. `[]` when the key is missing or valid. Pure. */
export function orgGuidanceProblems(team) {
  if (!isObject(team) || !Object.hasOwn(team, 'org_guidance')) return [];
  const org = team.org_guidance;
  if (!isObject(org)) return ['org_guidance: must be an object { "repo", "ref", "paths" }'];
  const out = [];
  if (typeof org.repo !== 'string' || !org.repo.trim() || /[\s\0]/.test(org.repo) || org.repo.startsWith('-')) out.push('org_guidance.repo: must be owner/name or a git URL');
  if (typeof org.ref !== 'string' || !REF.test(org.ref) || org.ref.includes('..')) out.push('org_guidance.ref: must be a tag or a 40-character commit SHA');
  const bad = (p) => typeof p !== 'string' || !p.trim() || p.startsWith('/') || p.includes('\0') || p.split('/').some((s) => s === '.' || s === '..');
  if (!Array.isArray(org.paths) || !org.paths.length || org.paths.some(bad)) out.push('org_guidance.paths: must be a non-empty list of folders or files inside the repository, such as "standards/"');
  return out;
}

/** The URL `git` clones: `owner/name` is a GitHub repository; a URL or a path stays as written. */
export function orgCloneUrl(repo) {
  return SLUG.test(repo) && !repo.startsWith('/') && !repo.startsWith('.') ? `https://github.com/${repo}.git` : repo;
}

/** Git never prompts: a private repository without credentials must fail fast, never wait on the terminal. */
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0' });

/** `<home>/.eminzo/org/<owner>__<name>-<8 hex of the URL's sha256>`; for a URL or a path, its last two segments. The hash keeps two hosts apart. */
export function orgCacheDir(home, repo) {
  const parts = repo.replace(/\.git\/?$/, '').split(/[/:]/).filter(Boolean);
  const name = parts.slice(-2).join('__').replace(/[^\w.-]/g, '_');
  const key = createHash('sha256').update(orgCloneUrl(repo)).digest('hex').slice(0, 8);
  return join(home, '.eminzo', 'org', `${name}-${key}`);
}

/**
 * Makes `org.ref` available in the cache and returns `{ ok: true, dir, sha }` (the commit it names), or `{ ok: false, reason }`.
 * A commit SHA or a tag already in the cache needs no network. A branch name is refused. Never throws.
 */
export function resolveOrg({ org, home, timeoutMs = 60_000 }) {
  const { repo, ref } = org;
  const url = orgCloneUrl(repo);
  const dir = orgCacheDir(home, repo);
  const isSha = SHA.test(ref);
  try {
    const git = (args) => run('git', args, { cwd: dir, env: gitEnv(), timeout: timeoutMs, killSignal: 'SIGKILL' });
    const local = () => {
      const r = git(['rev-parse', '--verify', '--quiet', `${isSha ? ref : `refs/tags/${ref}`}^{commit}`]);
      return r.status === 0 ? r.stdout.trim() : null;
    };
    if (!existsSync(join(dir, 'HEAD'))) {
      mkdirSync(dir, { recursive: true });
      const init = run('git', ['init', '--quiet', '--bare', dir], { env: gitEnv(), timeout: timeoutMs, killSignal: 'SIGKILL' });
      if (init.status !== 0) return { ok: false, reason: `could not create the cache ${dir}` };
    }
    const cached = local();
    if (cached) return { ok: true, dir, sha: cached };
    if (!isSha) {
      const ls = git(['ls-remote', '--heads', '--tags', url, `refs/heads/${ref}`, `refs/tags/${ref}`]);
      if (ls.status !== 0 || ls.error) return { ok: false, reason: `could not read ${repo}: ${(ls.stderr || ls.error?.message || `exit ${ls.status}`).trim().split('\n').slice(-1)[0]}` };
      const names = ls.stdout.split('\n').map((l) => l.split('\t')[1]).filter(Boolean);
      if (!names.some((n) => n === `refs/tags/${ref}`)) {
        if (names.includes(`refs/heads/${ref}`)) return { ok: false, reason: `org_guidance.ref ${ref} is a branch in ${repo}; use a tag or a 40-character commit SHA, so every machine reads the same version` };
        return { ok: false, reason: `org_guidance.ref ${ref} is not a tag of ${repo}` };
      }
    }
    const fetch = git(['fetch', '--quiet', '--no-tags', url, isSha ? ref : `+refs/tags/${ref}:refs/tags/${ref}`]);
    if (fetch.status !== 0 || fetch.error) return { ok: false, reason: `could not fetch ${ref} from ${repo}: ${(fetch.stderr || fetch.error?.message || `exit ${fetch.status}`).trim().split('\n').slice(-1)[0]}` };
    const sha = local();
    return sha ? { ok: true, dir, sha } : { ok: false, reason: `${ref} is not a commit of ${repo}` };
  } catch (err) {
    return { ok: false, reason: String(err.message ?? err).slice(0, 200) };
  }
}
