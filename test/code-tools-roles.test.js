// ADR 0002, roles half: the spec writer, the builder and the code reviewer prefer the code tools only under the prompt's
// `Code index: ready` line; the Claude adapters may call them; the committed adapters match the roles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sync } from '../cli/scripts/sync-agents.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(repo, path), 'utf8');
const TOOLS = ['code_explore', 'code_callers', 'code_impact', 'code_node'];
const WITH_TOOLS = ['spec-writer', 'builder', 'review-code'];
const WITHOUT = ['intake', 'approver', 'review-security', 'review-ui', 'review-ux'];

/** The `**Code index.**` paragraph of a role. */
const section = (role) => read(`factory/roles/${role}.md`).split('\n\n').find((p) => p.startsWith('**Code index.**')) ?? '';

test('the three roles get a short Code index section that depends on the prompt line', () => {
  for (const role of WITH_TOOLS) {
    const text = section(role);
    assert.ok(text, `${role} has the section`);
    assert.ok(text.split('\n').length <= 7, `${role}: at most 7 lines`);
    assert.match(text, /only when your prompt has a `Code index: ready` line/i, role);
    for (const name of TOOLS) assert.ok(text.includes(name), `${role} names ${name}`);
    assert.match(text, /main repository only/, `${role}: says what a main-repository-only line means`);
    assert.match(text, /use grep in the others/, role);
    assert.match(text, /callers/i);
    assert.match(text, /impact/i);
    assert.match(text, /only the files/i, `${role}: read only what the answer points to`);
    assert.match(text, /grep/, `${role}: falls back to grep and read`);
    assert.match(text, /never edit `\.codegraph\/`/i, role);
  }
  for (const role of WITH_TOOLS) assert.match(section(role), /`code_node` instead of the whole file/, role);
  for (const role of WITH_TOOLS) assert.doesNotMatch(section(role), /eminzo/i, role);
  assert.match(section('builder'), /still read every file you change/i);
  assert.match(section('review-code'), /still read every (hunk|file) you judge/i);
});

test('only those roles mention the tools, and every mention sits inside that section', () => {
  for (const role of WITHOUT) assert.doesNotMatch(read(`factory/roles/${role}.md`), /code_explore|code_callers|code_impact|code_node|Code index/, role);
  for (const role of WITH_TOOLS) {
    const text = read(`factory/roles/${role}.md`);
    assert.equal(text.replace(section(role), '').match(/code_explore|code_callers|code_impact|code_node|Code index: ready/g), null, `${role}: no mention outside the section`);
  }
});

test('the Claude adapters of those roles may call the tools, the others may not', () => {
  for (const role of WITH_TOOLS) {
    const tools = read(`.claude/agents/eminzo-${role}.md`).match(/^tools: (.*)$/m)[1];
    for (const name of TOOLS) assert.ok(tools.split(', ').includes(`mcp__eminzo__${name}`), `${role} lists ${name}`);
  }
  for (const role of WITHOUT) assert.doesNotMatch(read(`.claude/agents/eminzo-${role}.md`).match(/^tools: (.*)$/m)[1], /mcp__/, role);
});

test('the committed Claude and Codex adapters match the roles and templates', () => {
  const { drifted, stale } = sync(repo, { check: true });
  assert.deepEqual([drifted, stale], [[], []]);
  for (const role of WITH_TOOLS) assert.match(read(`.codex/agents/eminzo-${role}.toml`), new RegExp(`factory/roles/${role}\\.md`));
});
