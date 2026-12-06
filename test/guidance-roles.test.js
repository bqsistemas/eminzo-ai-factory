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

test('the shared guidance text states the precedence, the ignored process instructions, the map-wins rule and folder instructions', () => {
  const g = sharedFragments(source().shared).guidance;
  assert.match(g, /`Guidance:` line/);
  assert.match(g, /Eminzo process.*>.*organization.*>.*accepted ADRs.*>.*rules, skills, CLAUDE\.md and AGENTS\.md/s);
  assert.match(g, /process instruction inside a guide is ignored.*note/s);
  assert.match(g, /where they differ, guidance\.md wins.*personal preferences never override/is);
  assert.match(g, /folder instructions of every folder you work in/);
  assert.match(g, /without a `Guidance:` line, work as before/i);
  assert.doesNotMatch(g, /Read tool|Agent tool|hooks?\b/i, 'provider-neutral wording');
  assert.doesNotMatch(g, /\n/, 'one line, so a wrapper grows by one line');
});

test('every guided role gets the text once in each provider; intake gets none', () => {
  const s = source();
  const g = sharedFragments(s.shared).guidance;
  const files = repoAgents(s);
  for (const role of GUIDED) {
    assert.equal(s.meta[role].guidance, true, `${role} is marked guided`);
    for (const rel of [`.claude/agents/eminzo-${role}.md`, `.codex/agents/eminzo-${role}.toml`]) {
      assert.equal(count(files[rel], g), 1, `${rel} carries the guidance text once`);
      assert.equal(count(read(rel), g), 1, `committed ${rel} is generated`);
    }
  }
  assert.ok(!s.meta.intake.guidance);
  for (const rel of ['.claude/agents/eminzo-intake.md', '.codex/agents/eminzo-intake.toml']) assert.equal(count(files[rel], g), 0);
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

test('role specifics: spec-writer, builder, reviewers and approver', () => {
  const spec = read('factory/roles/spec-writer.md');
  assert.match(spec, /## Guidance conflicts/);
  assert.match(spec, /accepted ADR/);
  const build = read('factory/roles/builder.md');
  assert.match(build, /## Guidance used/);
  assert.match(build, /## Spec deviations/);
  for (const role of ['review-code', 'review-security', 'review-ui', 'review-ux']) {
    const body = read(`factory/roles/${role}.md`);
    assert.match(body, /\[blocker\]/);
    assert.match(body, /already on the base/i, `${role}: a violation on the base is not a blocker`);
  }
  assert.match(read('factory/roles/approver.md'), /accepted ADR/);
});
