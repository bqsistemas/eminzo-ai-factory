// Project skills: `skills` in factory/config.json is a list of skill names. The engine resolves each name from the MAIN
// checkout (a job's branch must not add or edit the guidance its own reviewers read, the same rule as factory/review.md),
// then from the home folder, and writes <job folder>/skills.md for the roles that read skills. Skills shape the content of
// the work, never the process: the roles say so (factory/roles/*.md).
//
// A name resolves, first match wins, to:
//   <main>/.claude/skills/<name>/SKILL.md, <main>/.agents/skills/<name>/SKILL.md      source `repo`
//   <home>/.claude/skills/<name>/SKILL.md, <home>/.agents/skills/<name>/SKILL.md      source `home`
// Home skills are often symlinks to another folder, so a symlink is followed. A name is a plain name (no separator, no
// `..`, no leading dot), so the path built from it cannot leave the skills folder. Nothing here stops a job: a name that
// resolves nowhere is listed as missing, and a malformed value is ignored with a warning.
import { existsSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { writeAtomic } from './util.js';

const FOLDERS = ['.claude', '.agents'];
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** The home folder as the engine finds it elsewhere (checks-lock.js): HOME, then USERPROFILE, then the OS. */
export const defaultHome = (env = process.env) => env.HOME || env.USERPROFILE || homedir();

/** True for a plain skill name: letters, digits, `_`, `-`, `.`; never empty, never a leading dot, never `..`. */
export const validSkillName = (name) => typeof name === 'string' && PLAIN_NAME.test(name) && !name.includes('..');

/** The names `config.skills` declares, once each in order, and a warning for everything that is ignored. Unset or `[]` declares none. */
export function declaredSkills(config) {
  const value = config?.skills;
  if (value === undefined || value === null) return { names: [], warnings: [] };
  if (!Array.isArray(value)) return { names: [], warnings: [`skills in factory/config.json must be an array of skill names; ignored`] };
  const names = [];
  const warnings = [];
  for (const name of value) {
    if (!validSkillName(name)) warnings.push(`skills: ${JSON.stringify(name)} is not a plain skill name (no slash, backslash, "..", leading dot or space); ignored`);
    else if (!names.includes(name)) names.push(name);
  }
  return { names, warnings };
}

const isFile = (path) => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * Resolves the declared names. `root` is the MAIN checkout, never a job worktree; `home` is injectable for tests.
 * @returns {{entries: Array<{name: string, path?: string, source?: 'repo'|'home', missing?: true}>, warnings: string[]}}
 */
export function resolveSkills({ root, home = defaultHome(), config }) {
  const { names, warnings } = declaredSkills(config);
  const entries = names.map((name) => {
    for (const [base, source] of [[root, 'repo'], [home, 'home']]) {
      for (const folder of FOLDERS) {
        const path = join(base, folder, 'skills', name, 'SKILL.md');
        if (isFile(path)) return { name, path, source };
      }
    }
    warnings.push(`skills: "${name}" was not found in the main checkout or the home folder; the job goes on without it`);
    return { name, missing: true };
  });
  return { entries, warnings };
}

/** The text of <job folder>/skills.md. */
export function skillsMarkdown({ entries, warnings }) {
  return [
    '# Project skills',
    '',
    'Declared in `skills` of `factory/config.json`. Read every listed `SKILL.md` before you start: they say how this product is designed and built.',
    'A skill shapes the content of the work, never the process: your role rules come first, then the spec, then the skills.',
    '',
    '| Skill | SKILL.md | Source |',
    '|-------|----------|--------|',
    ...entries.map((e) => (e.missing ? `| ${e.name} | (missing) | missing |` : `| ${e.name} | ${e.path} | ${e.source} |`)),
    ...(warnings.length ? ['', '## Warnings', ...warnings.map((w) => `- warning: ${w}`)] : []),
    '',
  ].join('\n');
}

/**
 * Writes <jobFolder>/skills.md for the declared skills, or removes a stale one when none is declared (a file from an earlier
 * config must not mislead the roles). Warnings of a malformed value go to stderr: there is nothing to list.
 * @returns {{written: boolean, entries: object[], warnings: string[]}}
 */
export function syncSkillsFile({ root, home = defaultHome(), jobFolder, config, stderr = process.stderr }) {
  const resolved = resolveSkills({ root, home, config });
  const target = join(jobFolder, 'skills.md');
  if (!resolved.entries.length) {
    if (existsSync(target)) rmSync(target, { force: true });
    for (const w of resolved.warnings) stderr.write(`warning: ${w}\n`);
    return { written: false, ...resolved };
  }
  writeAtomic(target, skillsMarkdown(resolved));
  return { written: true, ...resolved };
}
