// PR 2.1: the shared guidance line says an organization standard wins over the repository's guides, and where the exception lives.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sharedFragments } from '../cli/src/adapters.js';

const guidance = () => sharedFragments(readFileSync(new URL('../factory/templates/agent-shared.md', import.meta.url), 'utf8')).guidance;

test('the shared guidance line makes an organization standard win unless an accepted ADR records the exception', () => {
  const g = guidance();
  assert.match(g, /organization standard wins over the repository's guides unless an accepted ADR of the repository records the exception/);
  assert.match(g, /without that ADR, list it under `## Guidance conflicts`/);
  assert.doesNotMatch(g, /\n/, 'still one line');
});
