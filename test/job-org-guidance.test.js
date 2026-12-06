// PR 2.1: a job pins the organization source with the repository's guides, once, and warns when it cannot.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { INTAKE, ok, setup } from './helpers/job-harness.js';
import { orgSource } from './helpers/org-source.js';

function withOrg(org) {
  const s = orgSource();
  const t = setup();
  t.env.HOME = s.home;
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), org_guidance: { repo: s.bare, ref: 'v1', paths: ['standards/'], ...org } }));
  return { s, t };
}
async function accept(t) {
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  t.write(id, 'intake.md', INTAKE('ACCEPT'));
  const r = await t.job(id, 'to', 'spec');
  return { id, r };
}

test('accepting intake pins the organization standards first in guidance.md and records them in job.json', async () => {
  const { s, t } = withOrg();
  const { id, r } = await accept(t);
  ok(t, r);
  const { guidance } = t.json(id);
  assert.deepEqual(guidance.org, { repo: s.bare, ref: 'v1', sha: s.sha });
  assert.match(t.read(id, 'guidance.md'), /## Organization: .* @ v1\nPinned: v1 @ [0-9a-f]{12}\nStandards[^\n]*\n- standards\/api\/rest\.md/);
  assert.equal(t.read(id, 'guidance/org/standards/security.md'), '# Security\nNever log tokens.\n');
});

test('no access: the job goes on, the warning is printed and the map says the source is missing', async () => {
  const { t } = withOrg({ repo: '/nonexistent/eng-standards.git' });
  const { id, r } = await accept(t);
  ok(t, r);
  const { guidance } = t.json(id);
  assert.equal(guidance.org.missing, true);
  assert.ok(guidance.org.reason);
  assert.ok(guidance.sha, 'the repository is still pinned');
  assert.match(t.read(id, 'guidance.md'), /## Organization: \/nonexistent\/eng-standards\.git @ v1\nNot pinned: /);
  assert.match(r.stderr, /organization/i);
});

test('without org_guidance there is no org key and no warning', async () => {
  const t = setup();
  const { id, r } = await accept(t);
  ok(t, r);
  assert.equal(t.json(id).guidance.org, undefined);
  assert.doesNotMatch(r.stderr, /organization/i);
});
