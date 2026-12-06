// The spec names the skills the build follows; the builder reads them before its first edit and reviewers check the
// diff against them. Role text only: the guidance map already lists every skill with its description.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const flat = (rel) => read(rel).replace(/\s+/g, ' ');
const REVIEWERS = ['review-code', 'review-security', 'review-ui', 'review-ux'];

test('the spec writer names, in ## Design, the skills the build must follow, or none', () => {
  assert.match(flat('factory/roles/spec-writer.md'), /`Skills: <name>, <name>`.*as `guidance\.md` lists them.*`Skills: none`/i);
});

test('the builder reads the skills the spec names before its first code edit', () => {
  assert.match(flat('factory/roles/builder.md'), /the skills on the spec's `Skills:` line of its Design.*before your first code edit/i);
});

for (const role of REVIEWERS) {
  test(`${role} checks the diff against the skills the spec names`, () => {
    assert.match(flat(`factory/roles/${role}.md`), /check the diff against the skills on the spec's `Skills:` line; departing from a convention or a skill takes the lens's normal severity/i);
  });
}

test('the guide and the round doc explain company skills and that the spec names them', () => {
  const guide = flat('docs/guide.md');
  assert.match(guide, /Company skills/);
  assert.match(guide, /whole skill folder is copied.*`eminzo-\*` or `atlas-\*` are the factory's own and are not listed/);
  assert.match(guide, /\.claude\/skills\/<name>\/SKILL\.md/);
  assert.match(guide, /\.agents\/skills\/<name>\/SKILL\.md/);
  assert.match(guide, /only on a developer's machine.*not seen by the factory's agents/i);
  assert.match(flat('docs/how-a-round-runs.md'), /spec names the skills it applies/i);
});
