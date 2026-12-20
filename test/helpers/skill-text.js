// The orchestrator skills (.claude/skills/eminzo-factory, .agents/skills/eminzo-factory) keep their run loop in SKILL.md and
// their rare cases in references/<case>.md. A test that pins a rule reads the combined text (readSkill) or one reference
// (readReference), so the rule keeps its meaning wherever it lives.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** '.claude/skills/x/SKILL.md' -> '.claude/skills/x'. */
export const skillDir = (skillPath) => dirname(skillPath);

/** Sorted names (without .md) of the references of a skill. */
export function referenceFiles(skillPath, root = REPO) {
  const dir = join(root, skillDir(skillPath), 'references');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort() : [];
}

/** One reference of a skill, by name. */
export function readReference(skillPath, name, root = REPO) {
  return readFileSync(join(root, skillDir(skillPath), 'references', `${name}.md`), 'utf8');
}

/** SKILL.md followed by every reference, in name order. */
export function readSkill(skillPath, root = REPO) {
  const parts = [readFileSync(join(root, skillPath), 'utf8'), ...referenceFiles(skillPath, root).map((name) => readReference(skillPath, name, root))];
  return parts.join('\n');
}

/** Any repo file as text; an orchestrator SKILL.md reads as the combined skill, so a rule keeps its meaning wherever it lives. */
export function readText(path, root = REPO) {
  return /eminzo-factory\/SKILL\.md$/.test(path) ? readSkill(path, root) : readFileSync(join(root, path), 'utf8');
}
