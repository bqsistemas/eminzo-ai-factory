// ADR 0003, product and workspace levels, in the engine: the pinned read across levels, the automatic promotion when a job ends,
// `job memory promote`, and isolation between workspaces and products. Same fake Engram as the repo level.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, ok } from './helpers/job-harness.js';
import { setup as setupMerged, ok as okMerged, jobAt } from './helpers/job-pr-merged-harness.js';
import { installedEngram } from './helpers/fake-engram.js';
import { recordShared } from '../factory/lib/index-db.js';
import { upsertPairing } from '../factory/lib/sync-local.js';

const REPO = 'repo:bqsistemas:eminzo-ai-factory';
const PRODUCT = 'product:bqsistemas:eminzo-ai-factory';
const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const RELATED = [{ repo: 'bqsistemas/api', description: 'the api' }, { repo: 'bqsistemas/web', description: 'the web' }];
const SLUG = 'bqsistemas/eminzo-ai-factory';

function enable(t, extra = {}) {
  const file = join(t.root, 'factory/config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), memory: { enabled: true }, ...extra }));
}
/** Pairs the workspaces (the last is the active one) and registers `repos` in each, on the machine of `fake`. */
function link(t, fake, workspaces) {
  const indexFile = join(fake.home, 'index.sqlite');
  t.env.EMINZO_INDEX_PATH = indexFile;
  for (const w of workspaces) {
    upsertPairing({ HOME: fake.home }, { url: 'https://web.example.test', workspace_id: w.id, instance_id: 'i-1' });
    for (const repo of w.repos) recordShared(w.id, repo, { state: 'registered' }, indexFile);
  }
}
const lesson = (project, id, subject, fact) => ({
  project, title: `Lessons (job ${id}): ${subject}`, type: 'learning',
  content: `Source: lessons of job ${id} (factory/jobs/${id}/decision.md)\n- ${fact}`,
});
const newJob = async (t, title = 'Header abbreviate') => {
  t.issue(7, { title });
  return ok(t, await t.job('new', '7'));
};
const projectsOf = (fake, cmd = 'search') => fake.calls().filter((c) => c.argv[0] === cmd).map((c) => c.argv[c.argv.indexOf('--project') + 1]);

describe('job memory levels: the pinned read', { concurrency: true }, () => {
  test('a repository with a product reads its repo and its product, and memory.md lists them by level', async () => {
    const t = setup();
    const fake = installedEngram({ seed: [
      lesson(REPO, '001-old', 'Header habits', 'Never abbreviate the header by cutting words.'),
      lesson(PRODUCT, '002-pro', 'Header contract', 'The api sends the header unabbreviated.'),
      lesson('product:other:thing', '009-z', 'Header secret', 'header secret of another product'),
    ] });
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    const id = await newJob(t);
    assert.deepEqual(projectsOf(fake), [REPO, PRODUCT]);
    const md = t.read(id, 'memory.md');
    assert.match(md, new RegExp(`^Projects: ${REPO} \\(repo\\), ${PRODUCT} \\(product\\)$`, 'm'));
    assert.match(md, /^### 1\. repo \| lessons \| job 001-old \|/m);
    assert.match(md, /^### 2\. product \| lessons \| job 002-pro \|/m);
    assert.doesNotMatch(md, /another product/);
    const read = t.json(id).memory.read;
    assert.equal(read.results, 2);
    assert.equal(read.conflicts, 0);
    assert.deepEqual(read.levels, ['repo', 'product']);
  });

  test('two levels that disagree: memory.md marks the farther one overridden and the conflict is counted in job.memory', async () => {
    const t = setup();
    const fake = installedEngram({ seed: [
      lesson(REPO, '001-old', 'Header abbreviation', 'Never abbreviate the header by cutting words.'),
      lesson(PRODUCT, '002-pro', 'Header abbreviation', 'Always abbreviate the header to 12 characters.'),
    ] });
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    const id = await newJob(t);
    assert.match(t.read(id, 'memory.md'), /^### 2\. product \| lessons \| job 002-pro \| 2026-12-01 \| overridden by repo$/m);
    assert.equal(t.json(id).memory.read.conflicts, 1);
  });

  test('a job in workspace A never reads workspace B', async () => {
    const t = setup();
    const fake = installedEngram({ seed: [
      lesson(`workspace:${WS_A}`, '003-a', 'Header rule', 'Workspace A keeps headers short.'),
      lesson(`workspace:${WS_B}`, '004-b', 'Header rule', 'header secret of workspace B'),
    ] });
    t.env.HOME = fake.home;
    enable(t);
    link(t, fake, [{ id: WS_B, repos: ['other/thing'] }, { id: WS_A, repos: [SLUG] }]);
    const id = await newJob(t);
    assert.deepEqual(projectsOf(fake), [REPO, `workspace:${WS_A}`]);
    const md = t.read(id, 'memory.md');
    assert.match(md, /^### 1\. workspace \| lessons \| job 003-a \|/m);
    assert.doesNotMatch(md, /workspace B/);
  });

  test('a repository that is not registered in the active workspace reads no workspace at all', async () => {
    const t = setup();
    const fake = installedEngram({ seed: [lesson(`workspace:${WS_B}`, '004-b', 'Header rule', 'header secret of workspace B')] });
    t.env.HOME = fake.home;
    enable(t);
    link(t, fake, [{ id: WS_B, repos: ['other/thing'] }]);
    await newJob(t);
    assert.deepEqual(projectsOf(fake), [REPO]);
  });

  test('a repository outside any product reads only its own project', async () => {
    const t = setup();
    const fake = installedEngram({ seed: [lesson(PRODUCT, '002-pro', 'Header contract', 'header contract')] });
    t.env.HOME = fake.home;
    enable(t);
    await newJob(t);
    assert.deepEqual(projectsOf(fake), [REPO]);
  });

  test('every call names its project and never reads everything', async () => {
    const t = setup();
    const fake = installedEngram();
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    link(t, fake, [{ id: WS_A, repos: [SLUG] }]);
    await newJob(t);
    assert.ok(fake.calls().every((c) => c.argv.includes('--project') && !c.argv.includes('--all')));
  });
});

describe('job memory levels: automatic promotion', { concurrency: true }, () => {
  const DECISION = 'APPROVE\nThe work is finished.\n\n## Checks\n- [x] ok\n\n## Lessons\n- Never edit the lockfile by hand, regenerate it.\n\n## For the human\n';
  const merged = async (t) => {
    const id = await jobAt(t, 'approve');
    t.write(id, 'decision.md', DECISION);
    t.setPr(31, { state: 'MERGED', mergedAt: '2026-12-01T10:20:30.456Z' });
    okMerged(t, await t.job(id, 'to', 'merged'));
    return id;
  };

  test('the same lesson in another repository of the product is raised to the product, and job.memory says so', async () => {
    const t = setupMerged();
    const fake = installedEngram({ seed: [lesson('repo:bqsistemas:api', '003-api', 'Lockfile care', 'Never edit the lockfile by hand, regenerate it.')] });
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    link(t, fake, [{ id: WS_A, repos: [SLUG, 'bqsistemas/api', 'bqsistemas/web'] }]);
    const id = await merged(t);
    const rows = fake.store().filter((r) => r.project === PRODUCT);
    assert.equal(rows.length, 1);
    assert.match(rows[0].content, new RegExp(`^Promoted from: ${SLUG} job ${id}, bqsistemas/api job 003-api$`, 'm'));
    assert.deepEqual(t.json(id).memory.promoted.map((p) => [p.kind, p.to, p.ok, p.repos]), [['lessons', 'product', true, 2], ['lessons', 'workspace', true, 2]]);
    assert.deepEqual(fake.store().filter((r) => r.project === REPO).map((r) => r.topic).sort(), [`job/${id}/lessons`, `job/${id}/spec`]);
  });

  test('a lesson no other repository has stays at repo level', async () => {
    const t = setupMerged();
    const fake = installedEngram({ seed: [lesson('repo:bqsistemas:api', '003-api', 'Other', 'Pin the node version in the workflow file')] });
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    link(t, fake, [{ id: WS_A, repos: [SLUG, 'bqsistemas/api', 'bqsistemas/web'] }]);
    const id = await merged(t);
    assert.deepEqual(fake.store().filter((r) => r.project === PRODUCT), []);
    assert.equal(t.json(id).memory.promoted, undefined);
  });

  test('a product with no workspace pairing searches no other repository', async () => {
    const t = setupMerged();
    const fake = installedEngram({ seed: [lesson('repo:bqsistemas:api', '003-api', 'Lockfile care', 'Never edit the lockfile by hand, regenerate it.')] });
    t.env.HOME = fake.home;
    enable(t, { related_repos: RELATED });
    const id = await merged(t);
    assert.deepEqual(projectsOf(fake).filter((p) => p !== REPO && p !== PRODUCT), []);
    assert.equal(t.json(id).memory.promoted, undefined);
  });

  test('a repository with no product searches no other repository', async () => {
    const t = setupMerged();
    const fake = installedEngram({ seed: [lesson('repo:bqsistemas:api', '003-api', 'Lockfile care', 'Never edit the lockfile by hand, regenerate it.')] });
    t.env.HOME = fake.home;
    enable(t);
    await merged(t);
    assert.deepEqual(projectsOf(fake).filter((p) => p !== REPO), []);
  });
});

describe('job memory promote', { concurrency: true }, () => {
  const DECISION = 'APPROVE\nDone.\n\n## Lessons\n- Never edit the lockfile by hand.\n';
  const fakeGh = (t, login = 'tech-lead') => {
    const gh = join(t.dir, 'gh-login');
    writeFileSync(gh, `#!${process.execPath}\nif (process.argv[2] === 'api' && process.argv[3] === 'user') { process.stdout.write(${JSON.stringify(`${login}\n`)}); process.exit(0); }\nprocess.exit(1);\n`);
    chmodSync(gh, 0o755);
    t.env.FACTORY_GH = gh;
  };
  /** A job merged after an APPROVE (or with `decision`), on a machine with memory on. */
  const fixture = async (extra = {}, decision = DECISION) => {
    const t = setupMerged();
    const fake = installedEngram();
    t.env.HOME = fake.home;
    enable(t, extra);
    const id = await jobAt(t, 'approve');
    t.write(id, 'decision.md', decision);
    t.setPr(31, { state: 'MERGED', mergedAt: '2026-12-01T10:20:30.456Z' });
    okMerged(t, await t.job(id, 'to', 'merged'));
    fakeGh(t);
    return { t, fake, id };
  };
  const promoted = (fake) => fake.store().filter((r) => r.topic?.startsWith('marked/'));

  test('marks the lesson of a job for the product, recording the gh login of who ran it', async () => {
    const { t, fake, id } = await fixture({ related_repos: RELATED });
    const res = await t.job('memory', 'promote', id, 'lessons', '--to', 'product');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /promoted lessons of job .* to product/);
    const rows = fake.store().filter((r) => r.project === PRODUCT);
    assert.equal(rows.length, 1);
    assert.match(rows[0].content, /^Marked by: @tech-lead$/m);
    assert.match(rows[0].content, new RegExp(`^Promoted from: ${SLUG} job ${id}$`, 'm'));
    assert.match(rows[0].content, /^- Never edit the lockfile by hand\.$/m);
  });

  test('to the workspace, when this repository is registered in it', async () => {
    const { t, fake, id } = await fixture();
    link(t, fake, [{ id: WS_A, repos: [SLUG] }]);
    const res = await t.job('memory', 'promote', id, 'lessons', '--to', 'workspace');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fake.store().filter((r) => r.project === `workspace:${WS_A}`).length, 1);
  });

  test('a level the repository does not have is refused, nothing is written', async () => {
    const { t, fake, id } = await fixture();
    const res = await t.job('memory', 'promote', id, 'lessons', '--to', 'product');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*no product/m);
    assert.deepEqual(promoted(fake), []);
  });

  test('memory switched off: refused, nothing runs', async () => {
    const t = setupMerged();
    const fake = installedEngram();
    t.env.HOME = fake.home;
    const id = await jobAt(t, 'approve');
    t.write(id, 'decision.md', DECISION);
    fakeGh(t);
    const res = await t.job('memory', 'promote', id, 'lessons', '--to', 'product');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*memory is off/m);
    assert.deepEqual(fake.calls(), []);
  });

  test('a kind the job has nothing for is refused', async () => {
    const { t, fake, id } = await fixture({ related_repos: RELATED });
    const res = await t.job('memory', 'promote', id, 'clarifications', '--to', 'product');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*settled clarification/m);
    assert.deepEqual(promoted(fake), []);
  });

  test('lessons and spec only from a job that merged after an APPROVE', async () => {
    const open = setupMerged();
    const fake = installedEngram();
    open.env.HOME = fake.home;
    enable(open, { related_repos: RELATED });
    const id = await jobAt(open, 'approve');
    open.write(id, 'decision.md', DECISION);
    fakeGh(open);
    for (const kind of ['lessons', 'spec']) {
      const res = await open.job('memory', 'promote', id, kind, '--to', 'product');
      assert.equal(res.status, 1, kind);
      assert.match(res.stderr, /^refused: .*not merged/m);
    }
    const { t, fake: f2, id: id2 } = await fixture({ related_repos: RELATED }, 'ESCALATE\nNo.\n\n## Lessons\n- Never edit the lockfile by hand.\n');
    const res = await t.job('memory', 'promote', id2, 'lessons', '--to', 'product');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /^refused: .*APPROVE/m);
    assert.deepEqual(promoted(fake).concat(promoted(f2)), []);
  });

  test('escalation only from a job that escalated, and then from its reason', async () => {
    const { t, fake, id } = await fixture({ related_repos: RELATED });
    const no = await t.job('memory', 'promote', id, 'escalation', '--to', 'product');
    assert.equal(no.status, 1);
    assert.match(no.stderr, /^refused: .*escalat/m);
    const t2 = setupMerged();
    const f2 = installedEngram();
    t2.env.HOME = f2.home;
    enable(t2, { related_repos: RELATED });
    const id2 = await jobAt(t2, 'review');
    okMerged(t2, await t2.job(id2, 'to', 'needs-human', '--note', 'the change drops the retry the Goal asks for'));
    fakeGh(t2);
    const yes = await t2.job('memory', 'promote', id2, 'escalation', '--to', 'product');
    assert.equal(yes.status, 0, yes.stderr);
    assert.match(promoted(f2)[0].content, /drops the retry/);
    assert.deepEqual(promoted(fake), []);
  });

  test('a job that does not exist or has a corrupt job.json is refused, not a stack trace', async () => {
    const { t, id } = await fixture({ related_repos: RELATED });
    const none = await t.job('memory', 'promote', '999-nothing', 'lessons', '--to', 'product');
    assert.equal(none.status, 1);
    assert.match(none.stderr, /^refused: /m);
    writeFileSync(join(t.root, 'factory/jobs', id, 'job.json'), '{ not json');
    const bad = await t.job('memory', 'promote', id, 'lessons', '--to', 'product');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^refused: /m);
    assert.doesNotMatch(bad.stderr, /\n\s+at /);
  });

  test('without a gh login nobody is on record, so nothing is written', async () => {
    const { t, fake, id } = await fixture({ related_repos: RELATED });
    t.env.FACTORY_GH = join(t.dir, 'missing-gh');
    const res = await t.job('memory', 'promote', id, 'lessons', '--to', 'product');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /GitHub login/);
    assert.deepEqual(promoted(fake), []);
  });

  test('a wrong command line is a usage error', async () => {
    const { t, id } = await fixture();
    for (const args of [['memory', 'promote', id, 'lessons'], ['memory', 'promote', id, 'lessons', '--to', 'repo'], ['memory', 'promote', id, 'weird', '--to', 'product'], ['memory', 'nope']]) {
      const res = await t.job(...args);
      assert.equal(res.status, 2, args.join(' '));
    }
  });
});
