// The criteria check when a spec leaves the spec stage: `specCriteriaProblems` (pure) and the refusal of `to build` and
// `to spec-review` that sends the problems back to the spec writer. Rules: a. the spec has an `## Acceptance criteria` section;
// b. no AC is defined twice with different methods; c. no definition outside the section names an AC the section does not define.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { specCriteriaProblems } from '../factory/lib/selfcheck.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const configText = readFileSync(join(repo, 'factory/config.json'), 'utf8');
const ID = '009-criteria';
const CLEAN = '# Spec: x\n\n## Goal\nDo it.\n\n## Acceptance criteria\n- AC-1 [demo]: Given a, then b\n- AC-2 [test]: Given c, then d\n- AC-3: Given e, then f\n';
const JOB_333 = '# Spec: x\n\n## Assumptions\n- **AC-1 y AC-2 son `[demo]` por decisión del desarrollador.** Su evidencia es la captura.\n\n## Acceptance criteria\n- AC-1 [demo]: Given a, then b\n- AC-2 [demo]: Given c, then d\n- AC-3 [test]: Given e, then f\n';

// --- the pure check ------------------------------------------------------------------------------------------------------------

test('a clean spec and the job-333 spec have no problems', () => {
  assert.deepEqual(specCriteriaProblems(CLEAN), []);
  assert.deepEqual(specCriteriaProblems(JOB_333), []);
});

test('a. a spec with no Acceptance criteria section is a problem that names the heading', () => {
  const problems = specCriteriaProblems('# Spec: x\n\n## Goal\nDo it.\n\n- AC-1: a\n');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /no ## Acceptance criteria section/);
});

test('a. a section with no AC definition is the same problem as a missing section', () => {
  const missing = specCriteriaProblems('# Spec: x\n\n- AC-1: a\n');
  const empty = specCriteriaProblems('# Spec: x\n\n## Acceptance criteria\nTBD\n\n## Notes\n- AC-1: a\n');
  assert.deepEqual(empty, missing);
  assert.equal(empty.length, 1);
});

test('b. an AC defined twice with different methods is a problem naming the AC and both methods; the same method twice is fine', () => {
  const problems = specCriteriaProblems('# Spec: x\n\n## Acceptance criteria\n- AC-1 [demo]: a\n- AC-1: b\n- AC-2 [test]: c\n- AC-2 [test]: d\n');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /AC-1 .*defined more than once with different methods.*\[demo\].*\[test\]/);
});

test('b. an unknown tag counts as test, so [x] against [test] is the same method', () => {
  assert.deepEqual(specCriteriaProblems('# Spec: x\n\n## Acceptance criteria\n- AC-1 [x]: a\n- AC-1 [test]: b\n'), []);
  assert.equal(specCriteriaProblems('# Spec: x\n\n## Acceptance criteria\n- AC-1 [WIP]: a\n- AC-1 [demo]: b\n').length, 1);
});

test('c. an AC written under another heading and not defined in the section is a problem naming the AC and the line', () => {
  const problems = specCriteriaProblems('# Spec: x\n\n## Notes\n- AC-4 [demo]: lost\n\n## Acceptance criteria\n- AC-1: a\n');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /AC-4.*outside ## Acceptance criteria.*line 4.*move it under `## Acceptance criteria`, or reword the line so it does not start with AC-n/);
});

test('c. a fenced example outside the section is not a definition', () => {
  assert.deepEqual(specCriteriaProblems('# Spec: x\n\n## Notes\n```\n- AC-4: example\n```\n\n## Acceptance criteria\n- AC-1: a\n'), []);
});

test('a multi-repo spec keeps its ### sub-headings in the section and AC numbers are spec-wide', () => {
  const text = '# Spec: x\n\n## Acceptance criteria\n### api\n- AC-1 [test]: a\n### web\n- AC-2 [demo]: b\n';
  assert.deepEqual(specCriteriaProblems(text), []);
  assert.equal(specCriteriaProblems(`${text}### mobile\n- AC-2 [test]: c\n`).length, 1);
});

// --- the transitions -----------------------------------------------------------------------------------------------------------

function setup(spec, { team = {}, risk = 'high' } = {}) {
  const dir = tempDir('factory-spec-criteria-');
  const root = join(dir, 'root');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(configText), base: 'origin/main', ...team }));
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  const job = {
    id: ID, issue: 9, title: 'x', pr: null, branch: `factory/${ID}`, worktree, port: 3001, stage: 'spec', round: 0, max_rounds: 3,
    provider: 'claude', lane: 'normal', intake: { decision: 'ACCEPT', rescoped: false, risk, surfaces: [] },
    agents: { builder: 'opus', reviewers: { code: 'sonnet' } }, models: { builder: 'opus', reviewers: { code: 'sonnet' } },
    gate: null, reviews: {}, history: [], decision: null, note: '', parked_from: null, cost_usd: 0,
  };
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify(job));
  writeFileSync(join(jobDir, 'spec.md'), spec);
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!${process.execPath}\nprocess.exit(0);\n`);
  chmodSync(gh, 0o755);
  // A temp HOME: the engine reads ~/.eminzo/config.json (code_index, memory), which must never be this machine's.
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, FACTORY_ROOT: root, FACTORY_GH: gh, FACTORY_TRANSCRIPTS: join(dir, 'transcripts') };
  return {
    job: (...args) => spawnSync('sh', [join(repo, 'factory/bin/job'), ...args], { encoding: 'utf8', cwd: root, env }),
    stage: () => JSON.parse(readFileSync(join(jobDir, 'job.json'), 'utf8')).stage,
  };
}
const REVIEW = { spec_review: true };
const refusedWith = (res, ...patterns) => {
  assert.equal(res.status, 1, `expected a refusal, got: ${res.stdout}\n${res.stderr}`);
  assert.match(res.stderr, /^refused: the acceptance criteria in spec\.md are not valid: /m);
  for (const p of patterns) assert.match(res.stderr, p);
  assert.match(res.stderr, /the spec writer fixes them/);
};

// The engine refuses only a spec it cannot read ANY criterion from.
const UNREADABLE = {
  'no criterion at all': ['# Spec: x\n\n## Goal\nDo it.\n', /no ## Acceptance criteria section/],
  'an empty section, the criteria elsewhere': ['# Spec: x\n\n## Acceptance criteria\nTBD\n\n## Notes\n- AC-1: a\n', /no ## Acceptance criteria section/],
};

for (const [name, [spec, pattern]] of Object.entries(UNREADABLE)) {
  test(`spec > build is refused (${name})`, () => {
    const t = setup(spec);
    refusedWith(t.job(ID, 'to', 'build'), pattern);
    assert.equal(t.stage(), 'spec');
  });
  test(`spec > spec-review is refused (${name})`, () => {
    const t = setup(spec, { team: REVIEW });
    refusedWith(t.job(ID, 'to', 'spec-review'), pattern);
    assert.equal(t.stage(), 'spec');
  });
}

// Every other rule is a warning on stderr and the transition goes ahead.
const WARN = {
  'no section, legacy spec': ['# Spec: x\n\n## Goal\nDo it.\n\n- AC-1: a\n', /no ## Acceptance criteria section/],
  'two methods': ['# Spec: x\n\n## Acceptance criteria\n- AC-1 [demo]: a\n- AC-1: b\n', /AC-1 .*different methods/],
  'outside the section': ['# Spec: x\n\n## Notes\n- AC-7: lost\n\n## Acceptance criteria\n- AC-1: a\n', /AC-7 .*outside ## Acceptance criteria/],
};

for (const [name, [spec, pattern]] of Object.entries(WARN)) {
  test(`spec > build goes ahead with a warning (${name})`, () => {
    const t = setup(spec);
    const res = t.job(ID, 'to', 'build');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), `${ID} build`);
    assert.match(res.stderr, /^warning: spec\.md criteria: /m);
    assert.match(res.stderr, pattern);
    assert.equal(t.stage(), 'build');
  });
  test(`spec > spec-review goes ahead with a warning (${name})`, () => {
    const t = setup(spec, { team: REVIEW });
    const res = t.job(ID, 'to', 'spec-review');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, pattern);
    assert.equal(t.stage(), 'spec-review');
  });
}

test('the job-333 spec and a clean spec leave the spec stage without a warning', () => {
  for (const spec of [JOB_333, CLEAN]) {
    const build = setup(spec).job(ID, 'to', 'build');
    assert.equal(build.stdout.trim(), `${ID} build`);
    assert.doesNotMatch(build.stderr, /warning/);
    assert.equal(setup(spec, { team: REVIEW }).job(ID, 'to', 'spec-review').stdout.trim(), `${ID} spec-review`);
  }
});
