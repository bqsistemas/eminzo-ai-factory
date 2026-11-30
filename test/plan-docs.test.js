// Related repositories phase 4: the skills and the guide describe the plan sections and the mandatory
// spec approval. The parsed grammar itself is pinned in plan.test.js and intake-repositories.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

for (const path of ['.claude/skills/eminzo-factory/SKILL.md', '.agents/skills/eminzo-factory/SKILL.md']) {
  test(`${path}: a plan that names other repositories goes to spec review and the person approves`, () => {
    const text = read(path).replace(/\s+/g, ' ');
    assert.match(text, /rule: repo-plan/);
    assert.match(text, /## Repositories/);
    assert.match(text, /even when `spec_review` is off/);
    assert.match(text, /asks work from other repositories/);
    assert.match(text, /approve-spec` stays a person's command/);
    assert.match(text, /providers first/);
    assert.match(text, /### <name>/);
    assert.match(text, /surfaces: <list\|none>/);
    assert.doesNotMatch(text, /no issues are created yet|`## Wait`, |still builds only/i);
    assert.match(text, /one worktree per repository of the plan under `\.worktrees\/repos\/<name>\/<job-id>`/);
    assert.match(text, /`job <id> building <name>`/);
    assert.match(text, /refuses, naming the repository, a repository whose checkout is not `ok`/);
    assert.match(text, /next `run` tries `to build` again/);
  });
}

test('the guide documents the plan sections and the mandatory approval', () => {
  const text = read('docs/guide.md');
  assert.match(text, /### Cross-repository tasks/);
  for (const word of ['## Repositories', '## Contract', 'surfaces:', '### <name>', 'providers come first', 'additive']) assert.ok(text.includes(word), word);
  const section = text.slice(text.indexOf('### Cross-repository tasks'), text.indexOf('### Run mode and issue claims'));
  assert.doesNotMatch(section.replace(/older[\s\S]*?still reads[^.]*\./, ''), /pr_merged|own factory|hosted job|## Wait/);
  assert.match(text.replace(/\s+/g, ' '), /spec_review[^.]*off[^.]*approve|approv[^.]*even when `spec_review` is off/i);
  assert.match(text, /xs/);
  const flat = text.replace(/\s+/g, ' ');
  assert.doesNotMatch(flat, /still builds only this repository/);
  assert.match(flat, /one worktree per repository of the plan, under `\.worktrees\/repos\/<name>\/<job-id>`/);
  assert.match(flat, /`job <id> building <name>`/);
  assert.match(flat, /a related checkout itself stays read-only/);
});

test('the builder role has a section for several repositories', () => {
  const text = read('factory/roles/builder.md').replace(/\s+/g, ' ');
  assert.match(text, /\*\*Several repositories\.\*\*/);
  assert.match(text, /`factory\/bin\/job <job-id> building <name>`/);
  assert.match(text, /Never run `gh pr create`: the engine opens and links every pull request/);
  assert.match(text, /merged \.\.\.: do not change` is not touched/);
  assert.match(text, /checks: generated/);
});
