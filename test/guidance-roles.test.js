// PR 1.2: the roles that judge or build against the pinned guidance get the shared guidance text once, from
// factory/templates/agent-shared.md, in both providers; the role files keep only their own lines.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { repoAgents, sharedFragments } from '../cli/src/adapters.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const GUIDED = ['spec-writer', 'builder', 'review-code', 'review-security', 'review-ui', 'review-ux', 'approver'];
const source = () => ({
  meta: JSON.parse(read('factory/templates/agents.json')),
  claude: read('factory/templates/agent-claude.md'),
  codex: read('factory/templates/agent-codex.toml'),
  shared: read('factory/templates/agent-shared.md'),
});
const count = (text, part) => text.split(part).length - 1;
// Agents that carry the guidance text: the stage roles (spec-writer, builder) are delivered through the worker, which has it once.
const GUIDED_AGENTS = ['worker', 'review-code', 'review-security', 'review-ui', 'review-ux', 'approver'];

test('the shared guidance text states the precedence, the ignored process instructions, the map-wins rule and folder instructions', () => {
  const g = sharedFragments(source().shared).guidance;
  assert.match(g, /`Guidance:` line/);
  assert.match(g, /Eminzo process.*>.*accepted ADRs.*>.*rules, skills, CLAUDE\.md and AGENTS\.md/s);
  assert.match(g, /process instruction inside a guide is ignored.*note/s);
  assert.match(g, /where they differ, guidance\.md wins.*personal preferences never override/is);
  assert.match(g, /folder instructions of every folder you work in/);
  assert.match(g, /spec\.md lists under `## Guidance conflicts` in a spec a person approved is neither a blocker nor a deviation/);
  assert.match(g, /without a `Guidance:` line, read the root `CLAUDE\.md` and `AGENTS\.md`/i);
  assert.doesNotMatch(g, /Read tool|Agent tool|hooks?\b/i, 'provider-neutral wording');
  assert.doesNotMatch(g, /\n/, 'one line, so a wrapper grows by one line');
});

test('every guided agent gets the text once in each provider; the stage roles have no agent', () => {
  const s = source();
  const g = sharedFragments(s.shared).guidance;
  const files = repoAgents(s);
  for (const role of GUIDED_AGENTS) {
    assert.equal(s.meta[role].guidance, true, `${role} is marked guided`);
    for (const rel of [`.claude/agents/eminzo-${role}.md`, `.codex/agents/eminzo-${role}.toml`]) {
      assert.equal(count(files[rel], g), 1, `${rel} carries the guidance text once`);
      assert.equal(count(read(rel), g), 1, `committed ${rel} is generated`);
    }
  }
  for (const role of ['intake', 'spec-writer', 'builder']) {
    assert.equal(s.meta[role], undefined, `${role} has no agent data`);
    for (const rel of [`.claude/agents/eminzo-${role}.md`, `.codex/agents/eminzo-${role}.toml`]) assert.equal(files[rel], undefined, `${rel} is not generated`);
  }
});

test('the generator fails when a guided role has no shared guidance text', () => {
  const s = source();
  assert.throws(() => repoAgents({ ...s, shared: s.shared.replace(/\n## guidance\n[^\n]*\n?/, '\n') }), /no "## guidance" block/);
});

test('the role files hold their own lines and never repeat the shared paragraph', () => {
  for (const role of GUIDED) {
    const body = read(`factory/roles/${role}.md`);
    assert.match(body, /guidance\.md/, `${role} reads guidance.md`);
    assert.doesNotMatch(body, /Instructions already in your context|personal preferences never override|ignored and noted/i, `${role} repeats the shared text`);
    assert.doesNotMatch(body, /Read tool|Agent tool/);
  }
  assert.doesNotMatch(read('factory/roles/intake.md'), /guidance\.md/);
});
