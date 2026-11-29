// The plan of a cross-repo task, read from spec.md: which repositories change, in which order, what contract
// joins them and what each one waits for. Pure: no file, git or network access.
//
//   ## Repositories
//   1. <name>: provides|consumes|independent; <what changes>; built by: own factory|own factory (reuse #<n>)|hosted job|this job
//
//   ## Contract
//   <free text: what the provider adds and the consumer uses; additive only>
//
//   ## Wait
//   - <consumer> waits for <provider>: pr_merged
//
// A spec without `## Repositories` has no plan (`parsePlan` returns null) and behaves as a single-repository spec.
import { sectionLines } from './section.js';

export const ROLES = Object.freeze(['provides', 'consumes', 'independent']);
export const BUILT_BY = Object.freeze({ 'own factory': 'own-factory', 'hosted job': 'hosted-job', 'this job': 'this-job' });
export const CONDITIONS = Object.freeze(['pr_merged']);

const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s/;
// `own factory (reuse #<n>)` reuses the open delegated issue #<n> of that repository instead of creating one.
const REPOSITORY = /^\s*\d+[.)]\s+`?([^\s:`]+)`?\s*:\s*(provides|consumes|independent)\s*;\s*(.+?)\s*;\s*built by:\s*(?:(own factory)(?:\s*\(\s*reuse\s+#(\d+)\s*\))?|(hosted job)|(this job))\s*\.?\s*$/;
const NUMBERED = /^\d+[.)]\s/;
const WAIT = /^\s*[-*+]\s+`?([^\s:`]+)`?\s+waits for\s+`?([^\s:`]+)`?\s*:\s*(\S+?)\s*\.?\s*$/;
const NONE = /^\s*[-*+]\s+none\.?\s*$/i;

/**
 * The plan in `specText`, or null when it has no `## Repositories` section. Lines that do not fit the grammar are
 * reported in `problems` (never dropped); `validatePlan` adds the rules that need the product's repositories.
 * @returns {{ repositories: { name: string, role: string, changes: string, builtBy: string }[], contract: string | null,
 *   waits: { consumer: string, provider: string, condition: string }[], problems: string[] } | null}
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
    if (!m) { problems.push(`## Repositories: expected "<n>. <name>: provides|consumes|independent; <what changes>; built by: own factory|hosted job|this job", got ${JSON.stringify(text.trim())}`); continue; }
    repositories.push({ name: m[1], role: m[2], changes: m[3], builtBy: BUILT_BY[m[4] ?? m[6] ?? m[7]], ...(m[5] === undefined ? {} : { reuse: Number(m[5]) }) });
  }
  const waits = [];
  for (const { text } of sectionLines(specText, 'Wait', { exact: true }) ?? []) {
    if (!LIST_LINE.test(text) || NONE.test(text)) continue;
    const m = WAIT.exec(text);
    if (!m) { problems.push(`## Wait: expected "- <consumer> waits for <provider>: pr_merged", got ${JSON.stringify(text.trim())}`); continue; }
    waits.push({ consumer: m[1], provider: m[2], condition: m[3] });
  }
  const contractText = (sectionLines(specText, 'Contract', { exact: true }) ?? []).map((l) => l.text.trim()).join('\n').trim();
  return { repositories, contract: contractText || null, waits, problems };
}

/** The first cycle of the wait graph as `a -> b -> a`, or null. Edges go from a consumer to its provider. */
function findCycle(waits) {
  const next = new Map();
  for (const { consumer, provider } of waits) next.set(consumer, [...(next.get(consumer) ?? []), provider]);
  const state = new Map(); // 1 = on the path, 2 = done
  const path = [];
  const visit = (node) => {
    state.set(node, 1);
    path.push(node);
    for (const to of next.get(node) ?? []) {
      if (state.get(to) === 1) return [...path.slice(path.indexOf(to)), to];
      if (!state.has(to)) { const found = visit(to); if (found) return found; }
    }
    path.pop();
    state.set(node, 2);
    return null;
  };
  for (const node of next.keys()) if (!state.has(node)) { const found = visit(node); if (found) return found; }
  return null;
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
    waits: plan.waits.map((w) => ({ ...w, consumer: fix(w.consumer), provider: fix(w.provider) })),
  };
}

/**
 * Why a plan cannot be used, as readable lines (`[]` when it can).
 * @param plan the result of parsePlan (not null)
 * @param {{ main: string | null, related: { name: string, factory?: 'installed' | 'not-installed' }[] }} product
 *   `main`: the name of the main repository; `related`: each related repository's name and, when its checkout is
 *   known, whether it has a factory (a missing `factory` is not checked).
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
    const isMain = repo.name === main;
    if (!isMain && !known.has(repo.name)) {
      problems.push(`${repo.name} is not the main repository or a related repository (known: ${[main, ...known.keys()].filter(Boolean).join(', ') || 'none'})`);
      continue;
    }
    if (isMain && repo.builtBy !== 'this-job') problems.push(`the main repository ${repo.name} is built by this job, not by ${repo.builtBy.replace('-', ' ')}`);
    if (!isMain && repo.builtBy === 'this-job') problems.push(`${repo.name} is another repository and cannot be built by this job: use own factory or hosted job`);
    const factory = isMain ? undefined : known.get(repo.name)?.factory;
    if (repo.builtBy === 'own-factory' && factory === 'not-installed') problems.push(`${repo.name} is built by its own factory but its checkout has no factory: use hosted job, or install its factory`);
    if (repo.reuse !== undefined && repo.reuse < 1) problems.push(`${repo.name}: (reuse #${repo.reuse}) is not an issue number`);
    if (repo.builtBy === 'hosted-job' && factory === 'installed') problems.push(`${repo.name} is built by a hosted job but it has its own factory: use own factory`);
  }
  if (main && plan.repositories.length && !listed.has(main)) problems.push(`the main repository ${main} is not listed in ## Repositories (it is part of every plan)`);
  if (plan.repositories.some((r) => r.role !== 'independent') && !plan.contract) problems.push('## Contract is missing: a provider and a consumer need the contract between them (additive only)');
  const goodWaits = [];
  for (const wait of plan.waits) {
    const line = `${wait.consumer} waits for ${wait.provider}`;
    let good = true;
    for (const name of [wait.consumer, wait.provider]) {
      if (!listed.has(name)) { problems.push(`## Wait: ${name} is not listed in ## Repositories (${line})`); good = false; }
    }
    if (!CONDITIONS.includes(wait.condition)) { problems.push(`## Wait: condition ${JSON.stringify(wait.condition)} is not valid for "${line}" (the only condition is ${CONDITIONS.join(', ')})`); good = false; }
    if (good) goodWaits.push(wait);
  }
  // A wait is enforced by the factory that builds the consumer. An own-factory consumer lives in another factory, which cannot read
  // the job.json of a hosted job of this one, so nothing would hold it back.
  const builtBy = new Map(plan.repositories.map((r) => [r.name, r.builtBy]));
  for (const { consumer, provider } of goodWaits) {
    if (builtBy.get(consumer) === 'own-factory' && builtBy.get(provider) === 'hosted-job') {
      problems.push(`${consumer} is built by its own factory and cannot wait for ${provider}, which a hosted job builds: that wait lives in another factory and would not be enforced. Use hosted job for ${consumer} or drop the wait.`);
    }
  }
  const cycle = findCycle(goodWaits);
  if (cycle) problems.push(`## Wait has a cycle: ${cycle.join(' -> ')}`);
  else {
    const order = new Map(plan.repositories.map((r, i) => [r.name, i]));
    for (const { consumer, provider } of goodWaits) {
      if (order.get(provider) > order.get(consumer)) problems.push(`## Repositories: ${provider} must be listed before ${consumer}, which waits for it (provider first)`);
    }
  }
  return problems;
}

/** What job.json keeps of a plan: the repositories, the waits and whether a contract was written. */
export function planSummary(plan) {
  return { repositories: plan.repositories, waits: plan.waits, contract: plan.contract !== null };
}

/** True when the plan asks work from a repository other than `main` (so a person must approve the spec). */
export function otherRepositories(plan, main) {
  return plan.repositories.filter((r) => r.name !== main).map((r) => r.name);
}
