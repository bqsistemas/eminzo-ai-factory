// The drawer of a job that is not a plain job of the open repository (design boards D and D2): a part this factory builds in a
// related repository without a factory ("hosted"), and a job of a related repository with its own factory, read from its checkout
// and read only ("related"). Pure helpers: they run in the browser (imported by dashboard.js) and in Node (the tests). Texts come
// from the dictionary `T`; every value that reaches markup is escaped.
import { AGENTS, STAGE_COLUMNS, activeAgents, costLabel, formatDuration, linksHtml } from './activity.js';
import { artifactFiles, branchLink } from './pipeline-canvas.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const SLUG = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const GITHUB = 'https://github.com/';
/** A dictionary sentence with its `{name}` slots filled with plain text (escape the result). */
const sentence = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
const text = (T, key) => (isObject(T) && typeof T[key] === 'string' ? T[key] : key);

/** The name of a repository slug: the product's own name for it, or the last part of the slug. */
function nameOf(slug, repositories) {
  const found = Array.isArray(repositories) ? repositories.find((r) => r && r.repo === slug) : null;
  return typeof found?.name === 'string' ? found.name : String(slug ?? '').split('/').pop();
}

/** The part a hosted job builds, first: `Part docs · <task title>`. The "(docs part)" suffix the engine adds is dropped here, never in job.json. */
export function partTitle(job, T) {
  const name = String(job?.hosted?.name ?? '');
  const title = String(job?.title ?? job?.id ?? '');
  const suffix = ` (${name} part)`;
  return sentence(text(T, 'hostedPartTitle'), { name, title: name && title.endsWith(suffix) ? title.slice(0, -suffix.length) : title });
}

export const drawerTitle = (job, kind, T) => (kind === 'hosted' ? partTitle(job, T) : String(job?.title || job?.id || ''));

/** The mono line over the title. */
export function drawerIdLine(job, kind, ctx, T) {
  if (kind === 'hosted') return `${job.id} · ${sentence(text(T, 'partOfName'), { name: job.hosted?.name ?? '' })}`;
  if (kind === 'related') return `${job.id} · ${nameOf(job.repository, ctx?.repositories)}`;
  return `${job.id} · ${job.branch || ''} · ${job.stage}`;
}

/** The links under the title. `repoUrl` is the GitHub URL of the repository the job is shown under. */
export function drawerLinksHtml(job, kind, repoUrl, T) {
  if (kind === 'related') return linksHtml(job, `${GITHUB}${job.repository}`, T, { named: true, origin: true });
  return linksHtml(job, repoUrl, T);
}

/** The task and the part of the tasks view (tasks.json) that a job belongs to, joined by repository and raw job id, or null. */
export function taskOf(tasks, repository, id) {
  for (const task of Array.isArray(tasks?.tasks) ? tasks.tasks : []) {
    const part = (Array.isArray(task?.parts) ? task.parts : []).find((p) => p && p.repository === repository && p.job === id);
    if (part) return { task, part };
  }
  return null;
}

const ICON_RUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M8 6V4h8v2"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';

/**
 * The strips under the header: `{ source, merge }`, each `{ tone, html }` or null.
 * hosted: a teal strip (who runs it, where its branch and pull request are) and, while it awaits its merge, an amber one: the factory
 * never merges a hosted part. related: a blue strip (read from the checkout, read only) with a link the desktop can intercept
 * (`data-open-repo`). A job of the open repository has none.
 */
export function drawerStrips(job, kind, ctx, T) {
  if (kind === 'hosted') {
    const main = nameOf(job.executed_by, ctx?.repositories) || nameOf(ctx?.main, ctx?.repositories);
    const repo = String(job.hosted?.name ?? '');
    const source = { tone: 'teal', html: `${ICON_RUN}<span><b>${esc(`${sentence(text(T, 'tasksRunBy'), { main })}.`)}</b> ${esc(sentence(text(T, 'hostedStripBody'), { repo, main }))}</span>` };
    const slug = typeof job.hosted?.repo === 'string' && SLUG.test(job.hosted.repo) ? job.hosted.repo : null;
    const waiting = job.stage === 'awaiting-merge' && Number.isInteger(job.pr) && job.pr > 0 && slug;
    const merge = waiting ? {
      tone: 'amber',
      html: `<span><b>${esc(text(T, 'mergeStripLead'))}</b> ${esc(sentence(text(T, 'mergeStripBody'), { repo, n: job.pr }))}</span>`
        + `<a class="btn primary" href="${esc(`${GITHUB}${slug}/pull/${job.pr}`)}" target="_blank" rel="noopener">${esc(sentence(text(T, 'openPrIn'), { repo, n: job.pr }))}</a>`,
    } : null;
    return { source, merge };
  }
  if (kind === 'related') {
    const repo = nameOf(job.repository, ctx?.repositories);
    const slug = typeof job.repository === 'string' && SLUG.test(job.repository) ? job.repository : null;
    // The page cannot switch the app: the link is a plain GitHub link that the desktop turns into "open that repository" by `data-open-repo`.
    const open = slug ? `<a class="btn" data-open-repo="${esc(slug)}" href="${esc(`${GITHUB}${slug}`)}" target="_blank" rel="noopener">${esc(sentence(text(T, 'openRepoBtn'), { repo }))}</a>` : '';
    return { source: { tone: 'blue', html: `${ICON_LOCK}<span><b>${esc(sentence(text(T, 'relatedStripLead'), { repo }))}</b>${esc(sentence(text(T, 'relatedStripBody'), { repo }))}</span>${open}` }, merge: null };
  }
  return { source: null, merge: null };
}

const stageLabel = (stage) => STAGE_COLUMNS.find(([key]) => key === stage)?.[1] ?? String(stage ?? '');

/** "#312, step 3 of 3 · consumes" for the part of the task, or null without one. */
function taskLine(ctx, T) {
  const { part, task } = ctx ?? {};
  const issue = task?.origin?.issue;
  if (!Number.isInteger(issue) || !Number.isInteger(part?.step) || !Number.isInteger(part?.steps)) return null;
  const role = part.role === 'provides' || part.role === 'consumes' ? text(T, `tasksRole_${part.role}`) : '';
  return sentence(text(T, 'drawerTaskValue'), { n: issue, step: part.step, steps: part.steps }) + (role ? ` · ${role}` : '');
}

function agentLine(job, T, now) {
  const roles = activeAgents(job);
  if (!roles.length) return null;
  const started = Date.parse(job.started);
  const ms = now - started;
  const minutes = Math.floor(ms / 60000);
  // Over a day is not "how long it works now" (a stale clock, a demo): say nothing rather than a number of days.
  const time = !Number.isFinite(ms) || ms < 0 || ms > 86_400_000 ? '' : minutes < 60 ? `${minutes} min` : formatDuration(ms);
  const agent = roles.map((role) => AGENTS[role]?.label ?? role).join(', ');
  return sentence(text(T, 'drawerAgentWorking'), { agent, time }).replace(/ · $/, '');
}

/** The summary rows of the drawer (boards D and D2), or '' for a job of the open repository (its drawer shows the card). */
export function drawerSummaryHtml(job, kind, ctx, T, now = Date.now()) {
  if (kind !== 'hosted' && kind !== 'related') return '';
  const rows = [];
  const max = Number.isInteger(job.max_rounds) ? job.max_rounds : 3;
  const stage = stageLabel(job.stage);
  rows.push([text(T, 'drawerStage'), esc(job.round ? sentence(text(T, 'drawerStageValue'), { stage, n: job.round, max }) : stage)]);
  if (kind === 'hosted') rows.push([text(T, 'drawerRunsIn'), esc(nameOf(job.executed_by, ctx?.repositories))]);
  else {
    const agent = agentLine(job, T, now);
    if (agent) rows.push([text(T, 'drawerAgent'), esc(agent)]);
  }
  const task = taskLine(ctx, T);
  if (task) rows.push([text(T, 'drawerTask'), esc(task)]);
  rows.push([text(T, 'drawerCost'), esc(costLabel(job, T)), 'mono']);
  if (kind === 'hosted') {
    if (job.gate_verification === 'none') rows.push([text(T, 'drawerVerification'), `<span class="vchip warn">${esc(text(T, 'noAutoVerification'))}</span>`]);
    const slug = typeof job.hosted?.repo === 'string' && SLUG.test(job.hosted.repo) ? job.hosted.repo : null;
    const branch = slug ? branchLink(job, `${GITHUB}${slug}`) : null;
    if (typeof job.branch === 'string' && job.branch) {
      rows.push([text(T, 'drawerBranch'), branch ? `<a href="${esc(branch.href)}" target="_blank" rel="noopener">${esc(branch.label)}</a>` : esc(job.branch), 'mono']);
    }
  }
  return `<dl class="kv">${rows.map(([dt, dd, cls]) => `<dt>${esc(dt)}</dt><dd${cls ? ` class="${cls}"` : ''}>${dd}</dd>`).join('')}</dl>`;
}

/** The URL (relative to the page) of a Markdown file of a job of a related repository; `base` is the page's data prefix ('' or 'demo/'). */
export function relatedFileUrl(base, job, file) {
  const [owner, name] = String(job.repository).split('/').map(encodeURIComponent);
  return `${base}related/${owner}/${name}/jobs/${encodeURIComponent(job.id)}/${encodeURIComponent(file)}`;
}

/** The files of a related job the route can serve: those directly in the job folder (artifactFiles without round folders). */
export const relatedFiles = (job) => artifactFiles(job).filter((f) => !f.includes('/'));

/**
 * The tabs of a related job: the files that exist, in order. build.md shows dashed while the builder is still writing it.
 * @param {(file: string) => boolean} exists
 * @returns {{ file: string, missing: boolean }[]}
 */
export function relatedTabs(job, exists) {
  return relatedFiles(job).flatMap((file) => (exists(file) ? [{ file, missing: false }]
    : file === 'build.md' && job.stage === 'build' ? [{ file, missing: true }] : []));
}
