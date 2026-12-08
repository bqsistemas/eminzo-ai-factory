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
  test(`AC-3: ${role} reads the spec's skills before judging and writes the Skills read and Skills skipped lines`, () => {
    const text = flat(`factory/roles/${role}.md`);
    assert.match(text, /before judging, read each skill on the spec's `Skills:` line that bears on your lens/i);
    assert.match(text, /`Skills read: <names>` \(or `Skills read: none`\)/);
    assert.match(text, /`Skills skipped: <name> \(<why it does not bear on this lens>\)`.*\(or `Skills skipped: none`\)/);
    assert.match(text, /departing from a convention or a skill takes the lens's normal severity/i);
    assert.match(text, /breaking an accepted ADR or a MUST\/NEVER\/required rule that the diff introduces is a `\[blocker\]`/i);
  });

  test(`AC-3: the ${role} output format shows both Skills lines`, () => {
    const template = read(`factory/roles/${role}.md`).split('```').find((block) => /^VERDICT: PASS/.test(block.trim()));
    assert.match(template, /^Skills read: <names>$/m);
    assert.match(template, /^Skills skipped: <name> \(<why it does not bear on this lens>\)$/m);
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

test('the round doc and the guide describe the Skills lines of a review, the approve check and the single listing of a mirrored skill', () => {
  const round = flat('docs/how-a-round-runs.md');
  assert.match(round, /`Skills read: <names>`.*`Skills skipped: <name> \(<why>\)`/);
  assert.match(round, /approve is inconclusive when a routed review of the round leaves out a skill on the spec's `Skills:` line.*`Skills: none`.*xs lane/i);
  assert.match(round, /found in both `\.claude\/skills` and `\.agents\/skills` is listed and pinned once, from `\.claude\/skills`\./);
  assert.match(round, /on one line of `## Design`, `Skills: <name>, <name>` \(or `Skills: none`\)/);
  assert.match(flat('docs/guide.md'), /in both folders.*listed once, from `\.claude\/skills`/);
});
