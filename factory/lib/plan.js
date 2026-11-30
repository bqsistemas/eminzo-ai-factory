// The plan of a cross-repo task, read from spec.md: which repositories change, in which order (providers first: build
// order and merge order are the same), what contract joins them and which acceptance criteria belong to each one.
// Pure: no file, git or network access.
//
//   ## Repositories
//   1. <name>: provides|consumes|independent; <what changes>[; surfaces: none|ui, security, interaction]
//
//   ## Contract
//   <free text: what the provider adds and the consumer uses; additive only>
//
//   ## Acceptance criteria
//   ### <name>          (one sub-heading per repository when the plan lists 2 or more)
//   - AC-1: ...
//
// A spec without `## Repositories` has no plan (`parsePlan` returns null) and behaves as a single-repository spec.
// An older spec may still end a line with `; built by: ...` and carry a `## Wait` section: the suffix is accepted and
// ignored and the section is never read.
import { KNOWN_SURFACES } from './intake.js';
import { nameSlug } from './repos.js';
import { sectionLines } from './section.js';

export const ROLES = Object.freeze(['provides', 'consumes', 'independent']);

const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;
const REPOSITORY = /^\s*\d+[.)]\s+`?([^\s:`]+)`?\s*:\s*(provides|consumes|independent)\s*;\s*(.+?)(?:\s*;\s*surfaces:\s*([a-z, ]+?))?(?:\s*;\s*built by:\s*[^;]+?)?\s*\.?\s*$/;
const NUMBERED = /^\d+[.)]\s/;
const SUBHEADING = /^\s*#{3,6}\s+(.*?)\s*#*\s*$/;
const AC_LINE = /^\s*(?:[-*+]|\d+[.)]|\|)\s*(?:\*\*|`)?(AC-\d+)\b/i;

/** The surfaces of a `surfaces:` value: `none` is an empty list. */
const surfacesOf = (text) => (/^\s*none\s*$/i.test(text) ? [] : text.split(',').map((x) => x.trim()).filter(Boolean));

/** `{ heading, ids }[]` of the acceptance criteria, by `###` sub-heading, plus the ids that sit under none. */
function readAcs(specText) {
  const groups = [];
  const loose = [];
  let current = null;
  for (const { text } of sectionLines(specText ?? '', 'Acceptance criteria') ?? []) {
    const h = SUBHEADING.exec(text);
    if (h) { current = { heading: h[1].replace(/`/g, '').trim(), ids: [] }; groups.push(current); continue; }
    const id = AC_LINE.exec(text)?.[1]?.toUpperCase();
    if (id) (current ? current.ids : loose).push(id);
  }
  return { groups, loose };
}

/**
 * The plan in `specText`, or null when it has no `## Repositories` section. Lines that do not fit the grammar are
 * reported in `problems` (never dropped); `validatePlan` adds the rules that need the product's repositories.
 * `surfaces` is only present on a repository whose line says it (`none` is `[]`).
 * @returns {{ repositories: { name: string, role: string, changes: string, surfaces?: string[] }[], contract: string | null,
 *   acs: { groups: { heading: string, ids: string[] }[], loose: string[] }, problems: string[] } | null}
 */
export function parsePlan(specText) {
  const section = sectionLines(specText ?? '', 'Repositories', { exact: true });
  // Prose only (no numbered line) is not a plan: the section is a heading someone wrote for another purpose.
  if (section === null || !section.some(({ text }) => NUMBERED.test(text))) return null;
  const problems = [];
  const repositories = [];
  for (const { text } of section) {
    if (/^\s/.test(text)) continue; // an indented detail under a repository line
    if (!LIST_LINE.test(text)) continue;
    const m = REPOSITORY.exec(text);
    if (!m) { problems.push(`## Repositories: expected "<n>. <name>: provides|consumes|independent; <what changes>[; surfaces: none|ui, security, interaction]", got ${JSON.stringify(text.trim())}`); continue; }
    repositories.push({ name: m[1], role: m[2], changes: m[3], ...(m[4] === undefined ? {} : { surfaces: surfacesOf(m[4]) }) });
  }
  const contractText = (sectionLines(specText, 'Contract', { exact: true }) ?? []).map((l) => l.text.trim()).join('\n').trim();
  return { repositories, contract: contractText || null, acs: readAcs(specText), problems };
}

/**
 * The acceptance criteria of each repository: `Map<name, string[]>` of AC ids in spec order, from the `### <name>`
 * sub-headings of `## Acceptance criteria`. With `names` (the plan's canonical names) a heading written in another
 * case, or in backticks, is keyed by the canonical name; a heading that matches none is kept as written.
 */
export function acsByRepo(specText, names = []) {
  const canonical = new Map(names.map((name) => [name.toLowerCase(), name]));
  const out = new Map();
  for (const { heading, ids } of readAcs(specText).groups) {
    const key = canonical.get(heading.toLowerCase()) ?? heading;
    out.set(key, [...(out.get(key) ?? []), ...ids]);
  }
  return out;
}

/**
 * The plan with every repository name written as the product writes it (names match in any case). A name the product
 * does not know stays as written, so `validatePlan` can report it.
 */
export function normalizePlan(plan, { main, related }) {
  const canonical = new Map([...related.map((r) => r.name), main].filter(Boolean).map((name) => [name.toLowerCase(), name]));
  const fix = (name) => canonical.get(name.toLowerCase()) ?? name;
  return {
    ...plan,
    repositories: plan.repositories.map((r) => ({ ...r, name: fix(r.name) })),
    acs: plan.acs && { ...plan.acs, groups: plan.acs.groups.map((g) => ({ ...g, name: fix(g.heading) })) },
  };
}

/**
 * Why a plan cannot be used, as readable lines (`[]` when it can).
 * @param plan the result of parsePlan (not null)
 * @param {{ main: string | null, related: { name: string }[] }} product
 *   `main`: the name of the main repository; `related`: each related repository's name. Checkouts are not checked here:
 *   that happens when the build starts and the worktrees are made.
 */
export function validatePlan(raw, { main, related }) {
  const plan = normalizePlan(raw, { main, related });
  const problems = [...plan.problems];
  if (main && related.some((r) => r.name.toLowerCase() === main.toLowerCase())) {
    problems.push(`a related repository is named ${main}, like the main repository, so the name is ambiguous`);
  }
  if (!main) problems.push('the main repository has no name (repo in factory/config.json is not a GitHub repository), so the plan cannot be checked');
  const known = new Map(related.map((r) => [r.name, r]));
  const listed = new Set();
  for (const repo of plan.repositories) {
    if (listed.has(repo.name)) { problems.push(`${repo.name} is listed more than once in ## Repositories`); continue; }
    listed.add(repo.name);
    if (repo.name !== main && !known.has(repo.name)) {
      problems.push(`${repo.name} is not the main repository or a related repository (known: ${[main, ...known.keys()].filter(Boolean).join(', ') || 'none'})`);
    }
    const unknown = (repo.surfaces ?? []).filter((s) => !KNOWN_SURFACES.includes(s));
    if (unknown.length) problems.push(`## Repositories: ${repo.name} has an unknown surface ${unknown.join(', ')} (known: none, ${KNOWN_SURFACES.join(', ')})`);
  }
  const slugs = new Map();
  for (const name of listed) slugs.set(nameSlug(name), [...(slugs.get(nameSlug(name)) ?? []), name]);
  for (const [slug, names] of slugs) {
    if (names.length > 1) problems.push(`## Repositories: ${names.join(' and ')} would share the folder name ${slug} (worktrees, reports and branches are named by it); rename one of them`);
  }
  if (main && plan.repositories.length && !listed.has(main)) problems.push(`the main repository ${main} is not listed in ## Repositories (it is part of every plan)`);
  if (plan.repositories.some((r) => r.role !== 'independent') && !plan.contract) problems.push('## Contract is missing: a provider and a consumer need the contract between them (additive only)');
  const firstConsumer = plan.repositories.find((r) => r.role === 'consumes');
  const lateProvider = firstConsumer && plan.repositories.slice(plan.repositories.indexOf(firstConsumer) + 1).find((r) => r.role === 'provides');
  if (lateProvider) problems.push(`## Repositories: providers first: ${lateProvider.name} provides and must be listed before ${firstConsumer.name}, which consumes`);
  if (plan.repositories.length >= 2) problems.push(...acProblems(plan, listed));
  return problems;
}

/** The AC grouping rules for a plan of 2 or more repositories. */
function acProblems(plan, listed) {
  const problems = [];
  const { groups, loose } = plan.acs ?? { groups: [], loose: [] };
  for (const id of loose) problems.push(`## Acceptance criteria: ${id} is not under a repository sub-heading (### <name>)`);
  const withAcs = new Set();
  const seen = new Set();
  const dup = new Set();
  for (const { name, heading, ids } of groups) {
    if (!listed.has(name)) {
      if (ids.length) problems.push(`## Acceptance criteria: the sub-heading ${heading} is not a repository of the plan (${[...listed].join(', ')})`);
    } else if (ids.length) withAcs.add(name);
    for (const id of ids) { if (seen.has(id)) dup.add(id); seen.add(id); }
  }
  for (const id of loose) { if (seen.has(id)) dup.add(id); seen.add(id); }
  for (const id of dup) problems.push(`## Acceptance criteria: ${id} is used more than once (AC ids are unique across the spec)`);
  for (const name of listed) if (!withAcs.has(name)) problems.push(`## Acceptance criteria: ${name} has no acceptance criteria (one ### ${name} sub-heading with at least one AC)`);
  return problems;
}

/** What job.json keeps of a plan: the repositories and whether a contract was written. */
export function planSummary(plan) {
  return { repositories: plan.repositories, contract: plan.contract !== null };
}

/** True when the plan asks work from a repository other than `main` (so a person must approve the spec). */
export function otherRepositories(plan, main) {
  return plan.repositories.filter((r) => r.name !== main).map((r) => r.name);
}
