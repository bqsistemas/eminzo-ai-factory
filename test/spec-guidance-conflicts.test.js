// A spec that lists guidance conflicts (what the request can only meet by breaking an accepted ADR) always goes to spec review, whatever spec_review says. Each test builds a throwaway FACTORY_ROOT with a fake gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { guidanceConflicts } from '../factory/lib/guidance.js';
import { tempDir } from './helpers/tmp.js';
import { enterStage } from './helpers/stage-entry.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');
const ID = '008-conflicts';
const HEAD = '# Spec: x\n\n## Goal\nDo it.\n';
const ACS = '\n## Acceptance criteria\n- AC-1: it works.\n';
const CONFLICT = '- ADR-007 says the cart lives on the server; the request keeps it in the browser.';

const fakeGh = (stateFile) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
const fail = (msg) => { process.stderr.write(msg + '\\n'); process.exit(1); };
const [a, b] = args;
if (a === 'api' && b === 'user') process.stdout.write('alice\\n');
else if (a === 'issue' && (b === 'comment' || b === 'edit')) { /* accepted */ }
else fail('unexpected gh call: ' + args.join(' '));
`;

function setup({ spec, team = {} }) {
  const dir = tempDir('factory-conflicts-');
  const root = join(dir, 'root');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main', spec_review: false, ...team }, null, 2));
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({
    id: ID, issue: 8, title: 'x', pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage: 'spec', round: 0, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk: 'low', surfaces: [] },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0,
  }, null, 2));
  writeFileSync(join(jobDir, 'spec.md'), spec);
  enterStage(root, ID);
  const stateFile = join(dir, 'gh-state.json');
  const gh = join(dir, 'gh');
  writeFileSync(stateFile, '{}');
  writeFileSync(gh, fakeGh(stateFile));
  chmodSync(gh, 0o755);
  const env = { ...process.env, FACTORY_ROOT: root, FACTORY_GH: gh, FACTORY_TRANSCRIPTS: join(dir, 'transcripts') };
  return {
    dir,
    writeSpec: (text) => writeFileSync(join(jobDir, 'spec.md'), text),
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    json: () => JSON.parse(readFileSync(join(jobDir, 'job.json'), 'utf8')),
  };
}

const ok = (res) => { assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`); return res.stdout.trim(); };

test('guidanceConflicts reads the section: none, empty and missing give no conflict', () => {
  assert.deepEqual(guidanceConflicts(`${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}`), [CONFLICT.slice(2)]);
  for (const body of ['None', 'none.', '- None', '**None**', '*None*', '_n/a_', 'N/A.', '- Nothing', '', '\n\n', '<!-- none yet -->', '<!--\nmultiline\n-->\nNone']) {
    assert.deepEqual(guidanceConflicts(`${HEAD}\n## Guidance conflicts\n${body}\n${ACS}`), [], JSON.stringify(body));
  }
  assert.deepEqual(guidanceConflicts(HEAD + ACS), []);
  assert.deepEqual(guidanceConflicts(`${HEAD}\n## Guidance conflicts in the wild\n${CONFLICT}\n${ACS}`), [], 'a look-alike heading is not the section');
});

test('conflicts present: spec to build is refused with the reason, even with spec_review off', () => {
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}` });
  const res = t.job(ID, 'to', 'build');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /Guidance conflicts.*person must approve the spec, even when spec_review is off/s);
  assert.match(res.stderr, /to spec-review/);
  assert.equal(t.json().stage, 'spec');
});

test('conflicts present: spec to spec-review works even with spec_review off', () => {
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}` });
  assert.equal(ok(t.job(ID, 'to', 'spec-review')), `${ID} spec-review`);
  assert.equal(t.json().stage, 'spec-review');
});

for (const [label, body] of [['None', '## Guidance conflicts\nNone\n'], ['an empty section', '## Guidance conflicts\n\n'], ['no section', '']]) {
  test(`${label}: today's behavior (build goes ahead, spec-review is refused when spec_review is off)`, () => {
    const spec = `${HEAD}\n${body}${ACS}`;
    const t = setup({ spec });
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
    const u = setup({ spec });
    const res = u.job(ID, 'to', 'spec-review');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /spec_review does not ask for a spec review/);
  });
}

test('approved conflicts: spec-review, approve-spec, then to build succeeds', () => {
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}` });
  ok(t.job(ID, 'to', 'spec-review'));
  ok(t.job(ID, 'approve-spec'));
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
});

test('revise-spec with the conflicts still listed: to build is refused again', () => {
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}` });
  ok(t.job(ID, 'to', 'spec-review'));
  const notes = join(t.dir, 'notes.md');
  writeFileSync(notes, 'please reconsider\n');
  ok(t.job(ID, 'revise-spec', '--notes-file', notes));
  assert.equal(t.json().stage, 'spec');
  t.writeSpec(`${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}`); // the revised spec still lists them
  const res = t.job(ID, 'to', 'build');
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /Guidance conflicts/);
});

test('revise-spec that removes the conflicts: to build works with spec_review off', () => {
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${ACS}` });
  ok(t.job(ID, 'to', 'spec-review'));
  const notes = join(t.dir, 'notes.md');
  writeFileSync(notes, 'use the server cart\n');
  ok(t.job(ID, 'revise-spec', '--notes-file', notes));
  t.writeSpec(`${HEAD}\n## Guidance conflicts\nNone\n${ACS}`);
  assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
});

test('the refusal names the first conflict, cut to 120 characters', () => {
  const long = `- ${'x'.repeat(200)}`;
  const t = setup({ spec: `${HEAD}\n## Guidance conflicts\n${CONFLICT}\n${long}\n${ACS}` });
  const res = t.job(ID, 'to', 'build');
  assert.match(res.stderr, /ADR-007 says the cart lives on the server/);
  assert.doesNotMatch(res.stderr, /x{50}/);
  const u = setup({ spec: `${HEAD}\n## Guidance conflicts\n${long}\n${ACS}` });
  const cut = u.job(ID, 'to', 'build').stderr.match(/x+/)[0];
  assert.equal(cut.length <= 120, true);
});
