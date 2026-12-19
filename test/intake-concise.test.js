// Backlog 7: intake.md is read by the spec writer and the builder, and output tokens are the expensive ones, so the
// intake role sets a length budget and says where the words must not go. The parsed sections stay pinned in
// role-contract.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const role = readFileSync(join(repo, 'factory/roles/intake.md'), 'utf8').replace(/\s+/g, ' ');

test('intake role sets a word budget and lets a genuinely large scope exceed it', () => {
  assert.match(role, /about 250 to 350 words/);
  assert.match(role, /more only when the scope is genuinely large/);
});

test('intake role never restates the issue, keeps Files seen to one short clause and Reason to 1 or 2 sentences', () => {
  assert.match(role, /never restate the issue/i);
  assert.match(role, /one short clause per path/i);
  assert.match(role, /`## Reason`[^.]*one or two sentences|Reason is one or two sentences/i);
});

test('intake role keeps every section the engine and the next stages read', () => {
  for (const s of ['## Scope', '## Files seen', '## Repositories', '## Memory', '## Questions', '## Decisions', '## Reason']) assert.ok(role.includes(s), s);
});
