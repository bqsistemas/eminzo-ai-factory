// The job files of a related repository that has its own factory, for the dashboard's read-only drawer:
// GET /related/<owner>/<name>/jobs/<id>/<file>. Read only and strictly contained: only a `.md` file directly inside
// `factory/jobs/<id>/` of a repository listed in `related_repos`, whose checkout on this computer is ok and whose factory is
// installed. Every refusal is the same `null` (a plain 404): the answer never says why, and no path ever leaves this module.
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

import { checkoutState, factoryStatus } from './related.js';
import { isRepoSlug, validRelatedRepos } from './related-repos.js';
import { JOB_ID, effectiveConfig } from './util.js';

const OWNER = /^[A-Za-z0-9-]{1,39}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}(?:\.[A-Za-z0-9_-]{1,40}){0,3}\.md$/;
const MAX_BYTES = 2 * 1024 * 1024;

/** The decoded segments of `/related/<owner>/<name>/jobs/<id>/<file>`, or null when the path is not exactly that. */
export function relatedRequest(rawPath) {
  const path = String(rawPath ?? '').split('?')[0].split('#')[0];
  const raw = path.split('/');
  if (raw[0] !== '' || raw[1] !== 'related' || raw.length !== 7 || raw[4] !== 'jobs') return null;
  let owner;
  let name;
  let id;
  let file;
  try {
    [owner, name, id, file] = [raw[2], raw[3], raw[5], raw[6]].map(decodeURIComponent); // each segment alone: an encoded "/" or ".." stays inside it and fails its pattern
  } catch {
    return null;
  }
  if (!OWNER.test(owner) || !NAME.test(name) || name === '.' || name === '..' || !JOB_ID.test(id) || !FILE.test(file)) return null;
  const slug = `${owner}/${name}`;
  return isRepoSlug(slug) ? { owner, name, id, file } : null;
}

/** The checkout folder of a related repository whose files may be read, or null. Stays on this side: it is a local path. */
function readableCheckout(root, owner, name) {
  const { config } = effectiveConfig(root, { warn: () => {} });
  const wanted = `${owner}/${name}`.toLowerCase();
  const entry = validRelatedRepos(config).find((e) => e.repo.toLowerCase() === wanted);
  if (!entry) return null;
  const checkout = checkoutState(entry.repo, config.related_checkouts);
  return checkout.state === 'ok' && factoryStatus(checkout.path) === 'installed' ? checkout.path : null;
}

/**
 * The bytes of the Markdown file a request path names, or null. `root` is this repository's checkout.
 * @param {string} root
 * @param {string} rawPath the request path (`/related/<owner>/<name>/jobs/<id>/<file>`)
 * @returns {Promise<Buffer | null>}
 */
export async function relatedJobFile(root, rawPath) {
  const request = relatedRequest(rawPath);
  if (!request) return null;
  try {
    const checkout = readableCheckout(root, request.owner, request.name);
    if (!checkout) return null;
    const jobs = await realpath(join(checkout, 'factory', 'jobs'));
    if (!jobs.startsWith(`${await realpath(checkout)}${sep}`)) return null; // factory/ or jobs/ is a link that leaves the checkout
    const folder = await realpath(join(jobs, request.id));
    if (folder !== join(jobs, request.id)) return null; // the job folder is a link, or sits below one
    const real = await realpath(join(folder, request.file));
    if (dirname(real) !== folder || !real.endsWith('.md') || !(await stat(real)).isFile()) return null; // a link may only name another Markdown file of this very folder
    const bytes = await readFile(real);
    return bytes.length <= MAX_BYTES ? bytes : null;
  } catch {
    return null;
  }
}
