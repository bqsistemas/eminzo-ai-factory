// PR 1.3: guided Claude agents start without CLAUDE.md files (omitClaudeMd) and the no-map fallback reads them itself.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { claudeAgent, repoAgents, sharedFragments } from '../cli/src/adapters.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const GUIDED = ['spec-writer', 'builder', 'review-code', 'review-security', 'review-ui', 'review-ux', 'approver'];
const source = () => ({
  meta: JSON.parse(read('factory/templates/agents.json')),
  claude: read('factory/templates/agent-claude.md'),
  codex: read('factory/templates/agent-codex.toml'),
  shared: read('factory/templates/agent-shared.md'),
  roles: Object.fromEntries(['intake', 'spec-writer', 'builder'].map((r) => [r, read(`factory/roles/${r}.md`)])),
});
const front = (text) => text.match(/^---\n([\s\S]*?)\n---\n/)[1];

test('omitClaudeMd is set on the guided Claude agents and only there, from the same guidance flag', () => {
  const s = source();
  const files = repoAgents(s);
  for (const role of GUIDED) {
    assert.match(front(files[`.claude/agents/eminzo-${role}.md`]), /^omitClaudeMd: true$/m, role);
    assert.match(front(read(`.claude/agents/eminzo-${role}.md`)), /^omitClaudeMd: true$/m, `committed ${role}`);
  }
  assert.doesNotMatch(front(files['.claude/agents/eminzo-intake.md']), /omitClaudeMd/);
  for (const rel of Object.keys(files).filter((f) => f.endsWith('.toml'))) assert.doesNotMatch(files[rel], /omitClaudeMd/, 'Codex has no equivalent');
  // one source of truth: dropping the flag drops the field
  const meta = { ...s.meta, builder: { ...s.meta.builder, guidance: false } };
  assert.doesNotMatch(front(repoAgents({ ...s, meta })['.claude/agents/eminzo-builder.md']), /omitClaudeMd/);
});

test('the installed Claude agents keep the field', () => {
  for (const role of GUIDED) {
    const out = claudeAgent(read(`.claude/agents/eminzo-${role}.md`), { role: read(`factory/roles/${role}.md`), roleName: role, version: '1.0.0' });
    assert.match(front(out), /^omitClaudeMd: true$/m, role);
  }
});

test('without a Guidance line the agent reads the root and folder instructions itself', () => {
  const g = sharedFragments(source().shared).guidance;
  const tail = g.slice(g.indexOf('Without a `Guidance:` line'));
  assert.match(tail, /root `CLAUDE\.md` and `AGENTS\.md`/);
  assert.match(tail, /folder/i);
  assert.doesNotMatch(tail, /work as before/i);
  assert.doesNotMatch(g, /\n/, 'still one line');
});
