// The text of a cross-repo delegation: the markers that tie an issue of a related repository to the issue that asked for
// it, the body of a delegated issue and the readers of those markers. Pure: no file, git or network access.
//
//   <!-- factory:origin owner/main#12 -->          in the delegated issue: "I am one part of owner/main#12"
//   <!-- factory:wait owner/rel#74 pr_merged -->   in the delegated issue: "do not build before that pull request is merged"
//   <!-- factory:delegated owner/rel#75 -->        in a comment on the origin issue: "owner/rel#75 was created for this task"
//
// A marker is only a claim: anyone who can write an issue can paste one. The receiving factory trusts it only after it
// verified it (see `verifyOrigin` in job.js).
import { isRepoSlug } from './related-repos.js';

export const CONDITION = 'pr_merged';

const SLUG = '([A-Za-z0-9-]+/[A-Za-z0-9._-]+)';
const ORIGIN = new RegExp(`<!--\\s*factory:origin\\s+${SLUG}#([1-9]\\d*)\\s*-->`);
const WAIT = new RegExp(`<!--\\s*factory:wait\\s+${SLUG}#([1-9]\\d*)\\s+([a-z_]+)\\s*-->`, 'g');

export const originMarker = (repo, issue) => `<!-- factory:origin ${repo}#${issue} -->`;
export const waitMarker = (repo, issue, condition = CONDITION) => `<!-- factory:wait ${repo}#${issue} ${condition} -->`;
export const delegatedMarker = (repo, issue) => `<!-- factory:delegated ${repo}#${issue} -->`;

/**
 * The issue title reduced to characters that are inert in a shell and in markdown (job.json stores this; gh gets it as one argument).
 */
export function safeTitle(title) {
  return String(title ?? '').replace(/[\r\n]+/g, ' ').replace(/[^\p{L}\p{N} .,:_+#()/-]/gu, '')
    .replace(/\s+/g, ' ').trim().slice(0, 100) || 'Untitled';
}

/** Text that goes into an issue body as data: no HTML comment can open inside it, so it can never forge a marker. */
export const inert = (text) => String(text ?? '').replace(/\r/g, '').replace(/<!--/g, '< !--').replace(/-->/g, '-- >').trim();

/** The first origin marker of a body, as `{ repo, issue }` (a valid slug and a positive issue number), or null. */
export function parseOrigin(body) {
  const m = ORIGIN.exec(String(body ?? ''));
  if (!m || !isRepoSlug(m[1])) return null;
  const issue = Number(m[2]);
  return Number.isSafeInteger(issue) ? { repo: m[1], issue } : null;
}

/** Every wait marker of a body with a valid slug, a positive issue number and a known condition. No duplicates. */
export function parseWaits(body) {
  const waits = [];
  for (const m of String(body ?? '').matchAll(WAIT)) {
    const issue = Number(m[2]);
    if (!isRepoSlug(m[1]) || !Number.isSafeInteger(issue) || m[3] !== CONDITION) continue;
    if (!waits.some((w) => w.repo.toLowerCase() === m[1].toLowerCase() && w.issue === issue)) waits.push({ repo: m[1], issue, condition: m[3] });
  }
  return waits;
}

/** True when `text` holds the delegated marker of exactly `repo#issue` (the repository in any case). */
export function hasDelegated(text, repo, issue) {
  const wanted = delegatedMarker(repo, issue).toLowerCase();
  return String(text ?? '').toLowerCase().includes(wanted);
}

/** True when `text` holds the origin marker of exactly `repo#issue` (the repository in any case). */
export function hasOrigin(text, repo, issue) {
  return String(text ?? '').toLowerCase().includes(originMarker(repo, issue).toLowerCase());
}

/** The title of a delegated issue: the origin's title and where it comes from. */
export const delegatedTitle = (originTitle, main, issue) => `${safeTitle(originTitle)} (part of ${main}#${issue})`;

/**
 * The body of a delegated issue.
 * @param {{ main: string, issue: number, title: string, changes: string, contract: string | null,
 *   waits: { repo: string, issue: number }[] }} part `main` is the lowercase `owner/name` of the origin repository
 */
export function delegatedBody({ main, issue, title, changes, contract, waits }) {
  const lines = [
    `This issue is part of ${main}#${issue}: ${safeTitle(title)}. It is the work of this repository in a task that spans several repositories.`,
    '',
    '## What changes here',
    inert(changes) || 'See the contract.',
    '',
    '## Contract',
    inert(contract) || 'None written.',
    '',
    '## Waits',
    ...(waits.length ? waits.map((w) => `- Wait for ${w.repo}#${w.issue} to be merged before building (${CONDITION}).`) : ['- None: this part can start right away.']),
    '',
    originMarker(main, issue),
    ...waits.map((w) => waitMarker(w.repo, w.issue)),
    '',
  ];
  return lines.join('\n');
}

/** The comment that links an existing issue (reuse) to the origin: the marker and what is asked. */
export function reuseComment({ main, issue, title, changes, contract }) {
  return [
    `This issue is also part of ${main}#${issue}: ${safeTitle(title)}.`,
    '',
    '## What changes here',
    inert(changes) || 'See the contract.',
    '',
    '## Contract',
    inert(contract) || 'None written.',
    '',
    originMarker(main, issue),
    '',
  ].join('\n');
}

/** The handshake comment on the origin issue: one marker per delegated issue, in readable words. */
export function handshakeComment(delegations) {
  return [
    'The factory created or reused these issues for the other repositories of this task:',
    '',
    ...delegations.map((d) => `- ${d.repo}#${d.issue}${d.reused ? ' (an existing issue)' : ''}`),
    '',
    ...delegations.map((d) => delegatedMarker(d.repo, d.issue)),
    '',
  ].join('\n');
}
