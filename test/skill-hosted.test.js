// Related repositories phase 6 (part B): both copies of the orchestrator skill (Claude and Codex) tell the orchestrator how to run a
// hosted job, and stay consistent about it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const copies = { claude: '.claude/skills/eminzo-factory/SKILL.md', codex: '.agents/skills/eminzo-factory/SKILL.md' };

describe('the skill and hosted jobs', () => {
  for (const [name, path] of Object.entries(copies)) {
    const text = readFileSync(`${root}${path}`, 'utf8').replace(/\s+/g, ' ');
    test(`${name}: approve-spec then delegate creates hosted jobs, which run like any other job`, () => {
      assert.match(text, /\*\*Hosted jobs\.\*\*/);
      assert.match(text, /counts against `concurrency` while it is active/);
      assert.match(text, /spec writer writes a single-repository spec from its `issue\.md`/);
      assert.match(text, /only pushes/);
      assert.match(text, /never run `gh pr create`/);
    });

    test(`${name}: a hosted job parks in awaiting-merge until a person merges its PR in the related repository, and the orchestrator says so`, () => {
      assert.match(text, /never merges a hosted job/);
      assert.match(text, /`awaiting-merge`[^.]*whatever `auto_merge` says/);
      assert.match(text, /tell the person which pull request and repository/);
    });

    test(`${name}: an origin that waits for a hosted provider is checked with job wait`, () => {
      assert.match(text, /`repo_wait` entry with `job`/);
    });
  }
});
