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
    assert.match(text, /`job <id> delegate`|job <id> delegate/);
    assert.match(text, /`delegations`/);
    assert.match(text, /starts with `WAITING`/);
  });
}

test('the guide documents the plan sections and the mandatory approval', () => {
  const text = read('docs/guide.md');
  assert.match(text, /### Cross-repository tasks/);
  for (const word of ['## Repositories', '## Contract', '## Wait', 'pr_merged', 'additive', 'own factory', 'hosted job']) assert.ok(text.includes(word), word);
  assert.match(text.replace(/\s+/g, ' '), /spec_review[^.]*off[^.]*approve|approv[^.]*even when `spec_review` is off/i);
  assert.match(text, /xs/);
});

for (const path of ['.claude/skills/eminzo-factory/SKILL.md', '.agents/skills/eminzo-factory/SKILL.md']) {
  test(`${path}: run checks every waiting job with job wait and a waiting job uses no concurrency slot`, () => {
    const text = read(path).replace(/\s+/g, ' ');
    assert.match(text, /job <id> wait/);
    assert.match(text, /`repo_wait`/);
    assert.match(text, /`ready`.*`waiting`.*`needs-human`/);
    assert.match(text, /waits for another repository \(`repo_wait`\): none uses a `concurrency` slot|waits for another repository \(`repo_wait`\)\. `run` never approves/);
    assert.match(text, /redoes the plan with `to spec`/);
  });
}

test('the guide documents the wait, its failure and the only way forward', () => {
  const text = read('docs/guide.md').replace(/\s+/g, ' ');
  for (const word of ['job <id> wait', 'repo_wait', 'repo_waits', 'redoing the plan', '3 days', 'closedByPullRequestsReferences', 'EMINZO_WAIT_STALE_MS', 'redo-plan']) assert.ok(text.includes(word), word);
});

test('the guide documents how the receiving side verifies the origin', () => {
  const text = read('docs/guide.md').replace(/\s+/g, ' ');
  for (const word of ['author_association', 'factory:origin', 'factory:delegated', 'Origin marker not verified', 'Origin: owner/main#N (verified', 'verified_at']) assert.ok(text.includes(word), word);
});

for (const path of ['.claude/skills/eminzo-factory/SKILL.md', '.agents/skills/eminzo-factory/SKILL.md']) {
  test(`${path}: a delegated job verifies its origin and says so when it cannot`, () => {
    const text = read(path).replace(/\s+/g, ' ');
    assert.match(text, /created from a delegated issue \(`job.json` `origin`/);
    assert.match(text, /ordinary job and says so in `note`/);
  });
}

test('docs/mcp.md documents the repo waiting kind', () => {
  const text = read('docs/mcp.md').replace(/\s+/g, ' ');
  for (const word of ['waiting_for_repo', 'kind `repo`', '`repos`']) assert.ok(text.includes(word), word);
});
