// factory/bin/approve <job-id>: the deterministic approver. It runs the checks factory/roles/approver.md
// lists, none of which needs judgment, and is conservative: when unsure it is inconclusive.
//
//   approve       writes decision.md (APPROVE); prints "approve". A changed runtime dependency, when nothing else fails, is still an
//                 APPROVE with a `## For the human` section naming it: the factory then leaves the merge to a person (awaiting-merge)
//   escalate      writes decision.md (ESCALATE) for a hard blocker; prints "escalate: <reason>"
//   inconclusive  writes nothing; prints "inconclusive: <reasons>" and the orchestrator spawns the LLM approver
//   rework        writes nothing (job.json records it); prints "rework: <reason>", exit 0, when the ONLY file that conflicts with the base is
//                 factory/project.md and a round is left: the orchestrator runs `job <id> to build` and the builder merges the base and resolves it.
//                 Any other conflict, a conflict mixed with another file, the xs lane and the last round stay `escalate`
//
// The repo-specific parts come from the job and factory/config.json (`base`, `protected_tests`); nothing here
// names a stack, a file or a command of any one repo.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { diffEntries, isCiFile, isDenied, isManifest, isTestFile, opaqueReason, scopeTokens, xsLimitProblems } from './diff.js';
import { isMultiRepo, jobRepos } from '../job-repos.js';
import { approvalFacts, recordApproval, clearRework, recordInconclusive, recordRework } from './job.js';
import { acCriteria, specCriteriaLines } from './selfcheck.js';
import { reviewSkills, specSkills } from './guidance.js';
import { sectionLines } from './section.js';
import { Refused, Usage, baseRef, engineCommand, factoryRoot, isMain, run, runCli, writeAtomic } from './util.js';

const SENSITIVE = /auth|secret|credential|permission|migration|\.env/i;
const PROJECT_MD = 'factory/project.md';
const RUNTIME_KEYS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

/** The files `git merge-tree --write-tree --name-only -z` reports as conflicted: the names after the tree OID, up to the empty entry. */
export function conflictedFiles(stdout) {
  const parts = String(stdout).split('\0');
  const end = parts.indexOf('', 1);
  return parts.slice(1, end === -1 ? parts.length : end);
}

function runtimeDeps(text) {
  if (text === null) return null;
  try {
    const json = JSON.parse(text);
    return JSON.stringify(RUNTIME_KEYS.map((k) => Object.entries(json?.[k] ?? {}).sort(([a], [b]) => a.localeCompare(b))));
  } catch {
    return 'unreadable';
  }
}

/**
 * The repositories this approval looks at. A job of one repository is one target, the main checkout, exactly as before. With several, each
 * repository still open is a target: its worktree, its own base, and the head its reviewers saw.
 */
function targets(job, root, config) {
  const main = baseRef(config).base;
  if (!isMultiRepo(job)) return [{ name: null, main: true, cwd: root, base: main, reviewed: job.round_heads?.[job.round] }];
  return jobRepos(job).filter((r) => !r.merged).map((r) => (r.main
    ? { name: r.name, main: true, cwd: root, base: main, reviewed: job.round_heads?.[job.round], entry: r }
    : { name: r.name, main: false, cwd: r.worktree, base: r.base, reviewed: r.heads?.[job.round], entry: r }));
}

/** The files the spec's `## Design` names for a repository of several: `<name>:path` or `<owner>/<name>:path` tokens (the main one's may be bare). */
function designFiles(tokens, target) {
  const names = [target.entry?.name, target.entry?.slug].filter(Boolean).map((n) => n.toLowerCase());
  const own = [...tokens.foreign].flatMap((t) => {
    const i = t.lastIndexOf(':');
    return names.includes(t.slice(0, i).toLowerCase()) ? [t.slice(i + 1).replace(/^\.\//, '')] : [];
  });
  return new Set([...(target.main ? tokens.files : []), ...own]);
}

/** The bullets of the `## Criteria` section of this round's review by `lens`, or [] (no file, no section). An older round's review never counts. */
function criteriaBullets(dir, lens, round) {
  const file = join(dir, `round-${round}`, `review-${lens}.md`);
  if (!existsSync(file)) return [];
  return (sectionLines(readFileSync(file, 'utf8'), 'Criteria', { exact: true }) ?? []).map((l) => l.text).filter((t) => /^[-*]\s/.test(t));
}

/**
 * The `demo` and `inspect` criteria no reviewer confirmed, as sentences. Every `test` criterion rides on the gate and on the code reviewer's `[blocker]` for an untested one
 * (selfcheck only warns about it); these two have no test, so the reviewer says they checked it by a bullet `- AC-n ...` under `## Criteria` of THIS round's review:
 * `inspect` in review-code.md; `demo` in review-ui.md and/or review-ux.md when routed, else in review-code.md.
 */
function unconfirmedCriteria(facts, job) {
  const xs = job.lane === 'xs';
  const lines = xs ? (sectionLines(facts.intake ?? '', 'Scope') ?? []).map((l) => l.text) : specCriteriaLines(facts.spec ?? '');
  const visual = Object.keys(facts.lenses).filter((lens) => lens === 'ui' || lens === 'ux');
  const out = [];
  for (const c of acCriteria(lines)) {
    if (c.method === 'test') continue;
    const wanted = c.method === 'demo' && visual.length ? visual : ['code'];
    const named = new RegExp(`^[-*]\\s+(?:\\*\\*|\\x60)?AC-${c.n}(?!\\d)`, 'i');
    if (!wanted.some((lens) => criteriaBullets(facts.dir, lens, job.round).some((b) => named.test(b)))) out.push(`AC-${c.n} [${c.method}] is not confirmed in ${wanted.map((lens) => `review-${lens}.md`).join(' or ')}`);
  }
  return out;
}

/**
 * The spec's skills a routed review of this round leaves out, as `review-<lens>.md does not account for the skill(s) a, b ...`. `null` (no check) without pinned guidance, in lane xs, or when the spec names none.
 */
function unaccountedSkills(facts, job) {
  if (!job.guidance || job.lane === 'xs') return null;
  const skills = specSkills(facts.spec ?? '');
  if (!skills.length) return null;
  return Object.keys(facts.lenses).flatMap((lens) => {
    const round = facts.reviewRounds[lens] ?? job.round; // a carried lens keeps its review in the round that judged it
    const file = join(facts.dir, `round-${round}`, `review-${lens}.md`);
    const seen = reviewSkills(existsSync(file) ? readFileSync(file, 'utf8') : '');
    const missing = skills.filter((s) => !seen.has(s.toLowerCase()));
    return missing.length ? [`${round === job.round ? '' : `round-${round}/`}review-${lens}.md does not account for the skill(s) ${missing.join(', ')} (Skills read: or Skills skipped:)`] : [];
  });
}

/** Runs every check and returns { result, hard, soft, person, checks }: `person` holds what a person accepts by merging the PR. `git` runs in the main checkout, or in each repository's worktree for a job of several. */
export function inspect(root, id) {
  const facts = approvalFacts(id, root);
  const { job, config } = facts;
  const branch = `factory/${id}`;
  const multi = isMultiRepo(job);
  const list = targets(job, root, config);
  const hard = [];
  const soft = [];
  const person = [];
  const rework = [];
  const checks = [];
  const check = (label, ok, reason, list = soft) => {
    checks.push(`- [${ok ? 'x' : ' '}] ${label}${ok ? '' : `: ${reason}`}`);
    if (!ok) list.push(reason);
  };

  // 1. every routed lens's latest verdict is PASS
  const lenses = Object.entries(facts.lenses);
  const lensIssues = lenses.length ? lenses.flatMap(([lens, v]) => (v === 'PASS' ? [] : [v ? `${lens} latest verdict is ${v}` : `${lens} has no verdict`])) : ['no routed reviewers'];
  check('Latest verdict of every routed lens PASS', !lensIssues.length, lensIssues.join(', '));

  // 2. the last round's gate
  check('Last gate PASS', facts.gate === 'PASS', 'the last gate is not PASS');

  // 2b. a demo or inspect criterion has no test: a reviewer must say they checked it
  const unconfirmed = unconfirmedCriteria(facts, job);
  check('Every demo and inspect criterion is confirmed by a reviewer', !unconfirmed.length, unconfirmed.join('; '));

  // 2c. with pinned guidance, every routed review says it read or skipped each skill the spec names
  const unaccounted = unaccountedSkills(facts, job);
  if (unaccounted) check("Every routed review accounts for the spec's skills", !unaccounted.length, unaccounted.join('; '));

  const tokens = multi ? scopeTokens(facts.spec ?? '', 'Design') : null;
  const found = [];
  for (const target of list) {
    const { cwd, base } = target;
    const at = multi ? `${target.name}: ` : '';
    const git = (...args) => run('git', args, { cwd });

    // 3. the branch merges cleanly (a conflict is a hard blocker; an unreadable result is not an approval)
    const merge = git('merge-tree', '--write-tree', '--name-only', '-z', base, branch);
    if (merge.status === 0) check(`${at}Merges cleanly`, true);
    else if (merge.status === 1) {
      // Only factory/project.md in conflict (the team's shared notes, every job appends to it): the builder merges the base and resolves it.
      const only = conflictedFiles(merge.stdout).join() === PROJECT_MD && job.lane !== 'xs' && job.round < job.max_rounds;
      if (only) check(`${at}Merges cleanly`, false, `${at}only ${PROJECT_MD} conflicts with ${base}: merge ${base} into the branch and resolve it`, rework);
      else check(`${at}Merges cleanly`, false, `${at}the branch conflicts with ${base}; rework it onto ${base}`, hard);
    }
    else check(`${at}Merges cleanly`, false, `${at}git merge-tree could not run (exit ${merge.status})`);

    // 4. the diff is fully visible and stays inside the scope the spec set (xs jobs: intake's ## Scope)
    const entries = diffEntries(cwd, base, branch);
    const files = entries?.map((e) => e.path) ?? null;
    if (!entries) {
      check(`${at}Diff within scope`, false, `${at}the diff could not be read`);
    } else if (!entries.length) {
      check(`${at}Diff within scope`, false, `${at}the branch has no changes against the base (empty diff)`);
    } else {
      const opaque = entries.map(opaqueReason).filter(Boolean);
      // The lane picks the scope source, never whether a spec.md happens to exist.
      const xs = job.lane === 'xs';
      const scope = xs ? scopeTokens(facts.intake ?? '', 'Scope') : scopeTokens(facts.spec ?? '', 'Design');
      const where = xs ? "intake's ## Scope" : "the spec's ## Design";
      const problems = [...opaque.map((r) => `${at}${r}`)];
      if (scope.unsafe.length) problems.push(`${where} names a directory, glob or unsafe path (${scope.unsafe.join(', ')})`);
      const allowed = multi ? designFiles(tokens, target) : scope.files;
      if (!allowed.size) problems.push(`no files listed in ${where}${multi ? ` for ${target.name} (\`${target.name}:path\`)` : ''}, so the scope cannot be checked`);
      else {
        const outside = entries.filter((e) => !allowed.has(e.path)
          && !(e.status === 'A' && isTestFile(e.path))).map((e) => e.path);
        if (outside.length) problems.push(`${at}files outside the scope: ${outside.join(', ')}`);
      }
      check(`${at}Diff within scope`, !problems.length, problems.join('; '));
      if (xs) {
        const limits = xsLimitProblems(entries, config);
        check('Within the xs limits', !limits.length, `lane xs limits not met: ${limits.join('; ')}`);
      }
    }

    // 4b. the branch is still at the head the reviewers saw
    const head = git('rev-parse', branch).stdout.trim();
    check(`${at}Branch head is the reviewed head`, typeof target.reviewed === 'string' && head === target.reviewed,
      `${at}the branch head is not the head recorded at review; go back to build so a new round reviews it`);
    found.push({ target, files, git, head });
  }

  // 6 runs before 5: a repository whose runtime dependencies changed hands its manifests to the person who merges.
  const deps = found.map(({ target, files, git }) => {
    const manifests = (files ?? []).filter((f) => /(^|\/)package\.json$/.test(f));
    if (!manifests.length) return { target, changed: [], unreadable: [] };
    const point = git('merge-base', target.base, branch).stdout.trim();
    const show = (ref, f) => { const r = git('show', `${ref}:${f}`); return r.status === 0 ? r.stdout : null; };
    const pairs = manifests.map((f) => [f, runtimeDeps(show(point, f)), runtimeDeps(show(branch, f))]);
    const unreadable = pairs.filter(([, a, b]) => a === 'unreadable' || b === 'unreadable').map(([f]) => f);
    return { target, manifests, unreadable, changed: pairs.filter(([f, a, b]) => !unreadable.includes(f) && a !== b).map(([f]) => f) };
  });
  const personTargets = new Set(deps.filter((d) => d.changed.length).map((d) => d.target));
  const manifestsForPerson = [];

  // 5. judgment flags: each one needs a person or the LLM approver
  const flags = [];
  if (multi) flags.push(`several repositories (${list.length})`);
  if (job.intake?.risk === 'high') flags.push('risk high');
  if ((job.intake?.surfaces ?? []).includes('security')) flags.push('security surface');
  if (facts.deviations === null) flags.push('build.md has no Spec deviations section');
  else if (facts.deviations.length) flags.push(`spec deviations in build.md (${facts.deviations.length})`);
  for (const { target, files } of found) {
    const named = (f) => (multi && !target.main ? `${target.name}:${f}` : f);
    if (multi && (target.entry?.surfaces ?? []).includes('security') && !(job.intake?.surfaces ?? []).includes('security')) flags.push(`security surface (${target.name})`);
    for (const f of files ?? []) {
      if (SENSITIVE.test(f)) flags.push(`sensitive path: ${named(f)}`);
      // The protected tests and the engine and denied paths are the main repository's; another repository's CI configuration still needs a person.
      const manifests = personTargets.has(target) ? manifestsForPerson : flags;
      if (!target.main) {
        if (isCiFile(f)) flags.push(`CI configuration changed: ${named(f)}`);
        if (isManifest(f)) manifests.push(`dependency manifest changed: ${named(f)}`);
        continue;
      }
      if (Array.isArray(config.protected_tests) && config.protected_tests.includes(f)) flags.push(`protected test: ${f}`);
      if (isManifest(f)) manifests.push(`dependency manifest changed: ${f}`);
      if (isDenied(f, config)) flags.push(`engine, CI or denied path: ${f}`);
    }
  }
  check('No human-judgment areas', !flags.length, flags.join(', '));

  // 6. a changed runtime dependency needs a person to accept it, by merging the PR; unreadable manifests are never approved
  for (const { target, changed, unreadable } of deps) {
    const at = multi ? `${target.name}: ` : '';
    check(`${at}No new runtime dependency`, !changed.length, `${at}runtime dependencies changed in ${changed.join(', ')}`, person);
    if (unreadable.length) check(`${at}Manifests readable`, false, `${at}could not read the dependencies of ${unreadable.join(', ')}`);
  }
  if (person.length) person.push(...manifestsForPerson);

  const head = found.find((f) => f.target.main).head;
  const result = hard.length ? 'escalate' : rework.length ? 'rework' : soft.length ? 'inconclusive' : 'approve';
  return { result, hard, rework, soft, person, checks, dir: facts.dir, head, flags };
}

function decisionText(first, reason, checks, forHuman = []) {
  const human = forHuman.length ? ['', '## For the human', ...forHuman.map((r) => `- ${r}`)] : [];
  return [first, reason, '', `Decided by: ${engineCommand('approve')}`, '', '## Checks', ...checks, '', '## Lessons', 'None', ...human, ''].join('\n');
}

function main(args) {
  if (args.length !== 1) throw new Usage('approve <job-id>');
  const root = factoryRoot();
  let outcome;
  try {
    outcome = inspect(root, args[0]);
  } catch (err) {
    if (err instanceof Refused || err instanceof Usage) throw err;
    throw new Refused(err.message);
  }
  const { result, hard, rework, soft, person, checks, dir, head, flags } = outcome;
  if (result !== 'rework') clearRework(root, args[0]); // a rerun that is not a rework drops the earlier request
  if (result === 'approve') {
    const reason = person.length ? 'Every deterministic check passed; a person merges it to accept the dependency change.' : 'Every deterministic check passed.';
    writeAtomic(join(dir, 'decision.md'), decisionText('APPROVE', reason, checks, person));
    recordApproval(root, args[0], head); // job.js, the only writer of job.json, records who approved which head
    process.stdout.write('approve\n');
  } else if (result === 'rework') {
    recordRework(root, args[0], { head, reason: rework.join('; ') }); // job.js keeps it: `job <id> to build` reads it as the round's note
    process.stdout.write(`rework: ${rework.join('; ')}\n`);
  } else if (result === 'escalate') {
    writeAtomic(join(dir, 'decision.md'), decisionText('ESCALATE', `${hard[0].replace(/\.$/, '')}.`, checks));
    process.stdout.write(`escalate: ${hard.join('; ')}\n`);
  } else {
    recordInconclusive(root, args[0], { head, reasons: soft, flags }); // job.js keeps the reasons for counting later
    process.stdout.write(`inconclusive: ${[...soft, ...person].join('; ')}\n`);
  }
}

if (isMain(import.meta.url)) runCli(main);
