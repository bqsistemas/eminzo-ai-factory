// The card of a job on the board (design A3, A3-B, A3-J): an avatar in the corner while an agent works on it, a title cut to 3 lines,
// and, for a job that spans several repositories, the list of those repositories with what each one is doing. Pure helpers that run
// in the browser and in Node; every value that reaches markup is escaped, and the only unescaped strings are constants.
import { activeAgents, ago, costTimeHtml, linksHtml, roundChipsHtml, roundsOf } from './activity.js';
import { isMultiRepo, jobRepos, mergeOrder, repoStatus } from './job-repos.js';
import { laneChipHtml } from './job-files.js';
import { AGENT_LOOK, LENSES, jobRef, prsOwed } from './stations.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fill = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
const DONE = new Set(['merged', 'rejected']);
const CHECKED = new Set(['review', 'approve', 'merging', 'awaiting-merge', 'needs-human']); // stages whose repositories say their PR

/** The English words `repoStatus` returns, as dictionary keys. */
const WORD_KEYS = Object.freeze({
  merged: 'rrMerged', building: 'rrBuilding', ready: 'rrReady', later: 'rrLater', running: 'rrRunning',
  'checks pass': 'rrChecksOk', 'checks fail': 'rrChecksFail', 'generated checks pass': 'rrGeneratedOk', 'no verification': 'rrNoVerification',
  'yours to merge': 'rrYours', 'the factory, last': 'rrFactoryLast',
});
/** The dot of each tone: `ok` green, `run` amber with a halo, `chk` blue, `bad` red, `you` orange, `wait` muted ring, hollow for the rest. */
export const DOT = Object.freeze({ done: 'ok', run: 'run', ok: 'chk', bad: 'bad', you: 'you', wait: 'wait', idle: '' });

/** What a status says in the dictionary, plus its PR when the stage has one. */
export function repoWord(job, status, T) {
  // The fallback of `repoStatus` is the stage name itself: not a word of a repository, so only its PR is said.
  const base = Object.hasOwn(WORD_KEYS, status.word) ? T[WORD_KEYS[status.word]] : status.word === job.stage ? '' : status.word;
  if (!status.pr || !CHECKED.has(job.stage) || status.word === 'merged') return base;
  return base ? fill(T.rrWithPr, { word: base, n: status.pr }) : `PR #${status.pr}`;
}

/** The repository list of a card (`.repos .rr`): only for a job that spans 2 or more repositories. */
export function repoListHtml(job, T, { autoMerge = true } = {}) {
  if (!isMultiRepo(job)) return '';
  const order = new Map(mergeOrder(job, { autoMerge }).map((e) => [e.name, e.order]));
  const rows = jobRepos(job).map((repo) => {
    const status = repoStatus(job, repo, { autoMerge });
    const ordered = job.stage === 'awaiting-merge' && !repo.merged && order.has(repo.name);
    const dot = ordered ? `<span class="rd ord" aria-hidden="true">${order.get(repo.name)}</span>` : `<span class="rd ${DOT[status.tone] ?? ''}" aria-hidden="true"></span>`;
    return `<span class="rr${ordered ? ' ordered' : ''}" data-repo="${esc(repo.name)}">${dot}<b title="${esc(repo.name)}">${esc(repo.name)}</b><i class="t-${esc(status.tone)}" title="${esc(repoWord(job, status, T))}">${esc(repoWord(job, status, T))}</i></span>`;
  });
  return `<span class="repos" role="list" aria-label="${esc(T.rrAria)}">${rows.join('')}</span>`;
}

/** The agent avatar(s) in the card's corner: lit while it works, two stacked for two lenses. `checking` is the job holding the checks slot. */
export function cornerAvatarItems(job, T, { checking = false } = {}) {
  const items = activeAgents(job).map((name) => {
    const look = AGENT_LOOK[name];
    const lens = LENSES.find((l) => l.agent === name);
    const label = lens ? fill(T.reviewerOf, { lens: T[lens.label] }) : T[look.label];
    return `<span class="cav" style="--c: ${look.color}" data-agent="${esc(name)}" title="${esc(fill(T.agentWorking, { agent: label }))}"></span>`;
  });
  if (checking && job.stage === 'gate') items.push(`<span class="cav chk" style="--c: #4ade80" title="${esc(fill(T.agentWorking, { agent: T.roleChecks }))}"></span>`);
  return items;
}

/** The corner avatars as markup: one avatar, or several side by side (the card reserves their width, see `--cav`). */
export function cornerAvatarsHtml(job, T, opts = {}) {
  const items = cornerAvatarItems(job, T, opts);
  if (!items.length) return '';
  return items.length > 1 ? `<span class="cavs">${items.join('')}</span>` : items[0];
}

/** True when the job waits for a person to merge: its card gets the alert ring, as a job that needs a human does. */
const yoursToMerge = (job, autoMerge) => job.stage === 'awaiting-merge' && prsOwed(job, autoMerge) > 0;

/**
 * One card. `ctx`: `T` (dictionary), `repoUrl` (GitHub address of the repository, for the issue and PR links), `openable` (false: no
 * drawer here), `roTag` (the text of the read-only tag of another factory's job, which also dashes the card), `hit` (highlighted by an open
 * station list), `checking` (this job holds the checks slot), `autoMerge`, `detail` (the drawer's summary: rounds and the command hints), `repos` (false: no repository list, the drawer's table says it).
 */
export function cardHtml(job, ctx) {
  const { T, repoUrl, openable = true, roTag = null, hit = false, checking = false, autoMerge = true, detail = false, repos = true } = ctx;
  const alert = job.stage === 'needs-human' || yoursToMerge(job, autoMerge);
  const running = activeAgents(job).length > 0 || (checking && job.stage === 'gate');
  const issue = Number.isInteger(job.issue) && job.issue > 0 ? job.issue : '';
  const rows = detail ? roundsOf(job).map((r, i) => `<div class="round"><span class="n">R${i + 1}</span>${roundChipsHtml(r)}</div>`).join('') : '';
  const title = job.title || job.id;
  const classes = ['card', alert ? 'alert' : '', DONE.has(job.stage) ? 'merged' : '', running ? 'running' : '', roTag ? 'ro' : '', hit ? 'hit' : ''].filter(Boolean).join(' ');
  // The commands to act on a parked job live in the drawer; the card keeps a one-line muted note.
  const needsHumanHint = job.pr ? T.hintNeedsHumanPr : T.hintNeedsHumanNoPr;
  const hint = detail
    ? (job.stage === 'needs-human' ? `<span class="hint">${needsHumanHint}</span>${issue ? `<code class="cmd">/eminzo-factory rework ${esc(issue)}</code>` : ''}`
      : job.stage === 'spec-review' ? `<span class="hint">${T.hintSpecReview}</span>${issue ? `<code class="cmd">/eminzo-factory approve-spec ${esc(issue)}</code><code class="cmd">/eminzo-factory revise-spec ${esc(issue)} &lt;notes&gt;</code>` : ''}`
        : job.stage === 'awaiting-merge' ? `<span class="hint">${T.hintAwaitingMerge}</span>`
          : job.stage === 'needs-info' && !job.note ? `<span class="hint">${T.hintNeedsInfo}</span>` : '')
    : (!job.note && (job.stage === 'needs-human' || job.stage === 'spec-review' || job.stage === 'awaiting-merge' || job.stage === 'needs-info')
      ? `<span class="note muted">${esc({ 'needs-human': job.pr ? T.hintNeedsHumanPr : T.hintNeedsHumanNoPr, 'spec-review': T.hintSpecReview, 'awaiting-merge': T.hintAwaitingMerge, 'needs-info': T.hintNeedsInfo }[job.stage]).replace(/:$/, '')}</span>` : '');
  const corner = cornerAvatarItems(job, T, { checking }).length;
  return `<article class="${classes}" data-id="${esc(job.id)}" data-ref="${esc(jobRef(job))}"${corner ? ` style="--cav: ${corner}"` : ''}>
    ${cornerAvatarsHtml(job, T, { checking })}
    ${roTag ? `<span class="ro-tag" title="${esc(roTag)}">${esc(roTag)}</span>` : ''}
    <div class="card-top">
      <button class="open" data-id="${esc(job.id)}" aria-label="Open ${esc(job.id)}"${openable ? '' : ' disabled'}>
        <span class="id">${esc(job.id)}${laneChipHtml(job)}</span>
        <span class="title" title="${esc(title)}">${esc(title)}</span>
      </button>
      ${job.stage === 'merged' ? '<span class="done-check" aria-hidden="true"></span>' : ''}
    </div>
    ${linksHtml(job, repoUrl)}
    ${repos ? repoListHtml(job, T, { autoMerge }) : ''}
    ${rows ? `<div class="rounds">${rows}</div>` : ''}
    ${job.note ? `<div class="note">${esc(job.note)}</div>` : ''}${hint}
    <div class="meta"><span class="cost-time">${costTimeHtml(job, undefined, T)}</span>
      <span class="when">${job.round ? `round ${esc(job.round)}/${esc(job.max_rounds ?? 3)} · ` : ''}${ago(job.updated)}</span></div>
  </article>`;
}
