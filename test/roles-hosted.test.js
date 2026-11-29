// Related repositories phase 6 (part B): what the roles say about a hosted job (a job that builds a related repository without a
// factory). The generated adapters must carry the same text as factory/roles (sync-agents --check keeps them equal).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const role = (name) => readFileSync(`${root}factory/roles/${name}.md`, 'utf8');

describe('roles and a hosted job', () => {
  for (const name of ['review-code', 'review-security', 'review-ui', 'review-ux', 'approver']) {
    test(`${name} reads the change in the worktree of the prompt and knows what a Hosted: job is`, () => {
      const text = role(name);
      assert.match(text, /git -C <worktree> diff <base>\.\.\.factory\/<job-id>/);
      assert.match(text, /`Worktree:` line/);
      assert.match(text, /`Hosted:`/);
      if (name === 'approver') assert.match(text, /factory\/project\.md` describes the main repository only/);
      else assert.match(text, /factory\/project\.md` and `factory\/review\.md` describe the main repository only/);
      assert.match(text, /README and manifest/);
    });
  }

  test('the builder of a hosted job only pushes: the engine opens the pull request', () => {
    const text = role('builder');
    assert.match(text, /`Hosted:` line[^]*Never run `gh pr create`/);
    assert.match(text, /git push -u origin factory\/<job-id>/);
  });

  test('the spec writer writes a single-repository spec for a Hosted: issue', () => {
    const text = role('spec-writer');
    assert.match(text, /\*\*A hosted job\.\*\*/);
    assert.match(text, /`Hosted:`/);
    assert.match(text, /`## Contract`/);
    assert.match(text, /this repository alone|this repository only|that repository alone/);
  });

  test('no role names the product or the smoke checks', () => {
    for (const name of ['review-code', 'review-security', 'review-ui', 'review-ux', 'approver', 'builder', 'spec-writer', 'intake']) {
      assert.doesNotMatch(role(name), /eminzo|smoke/i, name);
    }
  });
});
