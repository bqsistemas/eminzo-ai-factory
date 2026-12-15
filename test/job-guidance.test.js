// The guidance snapshot in the job lifecycle: pinned when intake is accepted, named in the worker prompt, kept for the job.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pinJob } from '../factory/lib/guidance.js';
import { git, setup, ok, INTAKE } from './helpers/job-harness.js';
import * as lane from './helpers/lane-xs-harness.js';

const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const SPEC = '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n';

function commitGuides(t) {
  put(t.root, 'CLAUDE.md', '# Rules\nUse the logger.\n');
  put(t.root, 'docs/adr/0007-cart.md', '# ADR-007 Cart lives on the server\n\n## Status\nAccepted\n');
  put(t.root, 'factory/review.md', '# Review policy\n');
  git(t.root, 'add', '-f', '.');
  git(t.root, 'commit', '-q', '-m', 'guides');
  git(t.root, 'push', '-q', 'origin', 'main');
}

async function newJob(t) {
  t.issue(7, { title: 'Cart' });
  return ok(t, await t.job('new', '7'));
}

async function toReview(t, id) {
  t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'ui,interaction'));
  ok(t, await t.job(id, 'to', 'spec'));
  t.write(id, 'spec.md', SPEC);
  ok(t, await t.job(id, 'to', 'build'));
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ok(t, await t.job(id, 'to', 'gate'));
}

describe('guidance at intake', { concurrency: true }, () => {
  test('accepting intake pins the commit, copies the guides and writes guidance.md', async () => {
    const t = setup();
    commitGuides(t);
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    const { guidance } = t.json(id);
    assert.equal(guidance.sha, git(t.root, 'rev-parse', 'origin/main'));
    assert.equal(guidance.ref, 'origin/main');
    assert.equal(guidance.fetched, true);
    assert.ok(guidance.at);
    const map = t.read(id, 'guidance.md');
    assert.match(map, /^# Guidance for job /);
    assert.match(map, /\[accepted\] ADR-007 Cart lives on the server/);
    assert.equal(t.read(id, 'guidance/' + map.match(/^## (.+)$/m)[1] + '/CLAUDE.md'), '# Rules\nUse the logger.\n');
  });

  test('the xs lane pins too', async () => {
    const t = lane.setup();
    const id = await lane.xsToBuild(t);
    assert.equal(t.json(id).lane, 'xs');
    assert.ok(t.json(id).guidance.sha);
    assert.ok(existsSync(join(t.root, 'factory/jobs', id, 'guidance.md')));
  });

  test('the pinned commit survives main moving and a re-run of the transition keeps it', async () => {
    const t = setup();
    commitGuides(t);
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    const first = t.json(id).guidance;
    put(t.root, 'CLAUDE.md', '# Moved\n');
    git(t.root, 'commit', '-qam', 'move');
    git(t.root, 'push', '-q', 'origin', 'main');
    t.write(id, 'spec.md', SPEC);
    ok(t, await t.job(id, 'to', 'build'));
    assert.deepEqual(t.json(id).guidance, first);
  });

  test('a failure to pin warns and the transition still succeeds, without guidance', async () => {
    const t = setup();
    commitGuides(t);
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    mkdirSync(join(t.root, 'factory/jobs', id, 'guidance.md'), { recursive: true });
    const res = await t.job(id, 'to', 'spec');
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /warning: could not pin the guidance/);
    assert.equal(t.json(id).guidance, undefined);
    assert.equal(t.json(id).stage, 'spec');
  });

  test('a repository with no guides does not break anything', async () => {
    const t = setup();
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT'));
    ok(t, await t.job(id, 'to', 'spec'));
    assert.ok(t.json(id).guidance.sha);
    assert.match(t.read(id, 'guidance.md'), /No guides found in this repository\./);
  });
});

describe('worker prompt', { concurrency: true }, () => {
  test('a pinned job names guidance.md and drops the review policy line', async () => {
    const t = setup();
    commitGuides(t);
    const id = await newJob(t);
    await toReview(t, id);
    const out = (await t.job(id, 'prompt')).stdout;
    assert.ok(out.split('\n').includes(`Guidance: ${join(t.root, 'factory/jobs', id)}/guidance.md`), out);
    assert.ok(!out.includes('Review policy: factory/review.md (main checkout)'));
  });

  test('a job without guidance keeps today\'s prompt lines', async () => {
    const t = setup();
    commitGuides(t);
    put(t.root, 'factory/review.md', '# Review policy\n');
    const id = await newJob(t);
    await toReview(t, id);
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    const job = JSON.parse(readFileSync(file, 'utf8'));
    delete job.guidance;
    writeFileSync(file, JSON.stringify(job));
    const out = (await t.job(id, 'prompt')).stdout;
    assert.ok(!out.includes('Guidance:'));
    assert.match(out, /^Review policy: factory\/review.md \(main checkout\)$/m);
  });
});

describe('pinJob', () => {
  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e.com' };
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  function repoWith(dir, name, files) {
    const origin = join(dir, `${name}.git`);
    g(dir, 'init', '-q', '--bare', '-b', 'main', origin);
    const clone = join(dir, name);
    mkdirSync(clone);
    g(clone, 'init', '-q', '-b', 'main');
    for (const [rel, text] of Object.entries(files)) put(clone, rel, text);
    g(clone, 'add', '.');
    g(clone, 'commit', '-q', '-m', 'init');
    g(clone, 'remote', 'add', 'origin', origin);
    g(clone, 'push', '-q', 'origin', 'main');
    return clone;
  }

  test('several repositories get one section each, a missing checkout is listed as missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pinjob-'));
    const web = repoWith(dir, 'tienda-web', { 'CLAUDE.md': '# web\n' });
    const api = repoWith(dir, 'pagos-api', { 'AGENTS.md': '# api\n' });
    const jobDir = join(dir, 'job');
    const guidance = pinJob({
      dir: jobDir, jobId: '041-x', now: '2026-12-06T10:00:00Z',
      repos: [
        { name: 'tienda-web', checkout: web, remote: 'origin', branch: 'main' },
        { name: 'pagos-api', checkout: api, remote: 'origin', branch: 'main' },
        { name: 'docs', checkout: null, remote: 'origin', branch: 'main' },
      ],
    });
    assert.equal(guidance.repos.length, 3);
    assert.deepEqual(guidance.repos.map((r) => r.name), ['tienda-web', 'pagos-api', 'docs']);
    assert.equal(guidance.repos[2].missing, true);
    assert.equal(guidance.sha, guidance.repos[0].sha);
    const text = readFileSync(join(jobDir, 'guidance.md'), 'utf8');
    for (const h of ['## tienda-web', '## pagos-api', '## docs']) assert.ok(text.includes(h), h);
    assert.match(text, /Root instructions \(always read\): guidance\/pagos-api\/AGENTS.md/);
    assert.match(text, /Not pinned: no local checkout/);
    assert.ok(existsSync(join(jobDir, 'guidance/tienda-web/CLAUDE.md')));
  });

  test('a skipped guide stays listed when the map is rendered again for a repository added later', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pinjob-'));
    const web = repoWith(dir, 'tienda-web', { 'CLAUDE.md': '# web\n' });
    symlinkSync('../../outside.md', join(web, 'AGENTS.md'));
    g(web, 'add', '.');
    g(web, 'commit', '-q', '-m', 'link');
    g(web, 'push', '-q', 'origin', 'main');
    const api = repoWith(dir, 'pagos-api', { 'CLAUDE.md': '# api\n' });
    const jobDir = join(dir, 'job');
    const main = { name: 'tienda-web', checkout: web, remote: 'origin', branch: 'main' };
    const first = pinJob({ dir: jobDir, jobId: 'j-1', repos: [main] });
    assert.deepEqual(first.skipped, [{ path: 'AGENTS.md', reason: 'outside the repo' }]);
    const second = pinJob({ dir: jobDir, jobId: 'j-1', repos: [main, { name: 'pagos-api', checkout: api, remote: 'origin', branch: 'main' }], previous: first });
    assert.match(readFileSync(join(jobDir, 'guidance.md'), 'utf8'), /^Skipped: AGENTS\.md \(outside the repo\)$/m);
    assert.deepEqual(second.repos[0].skipped, first.skipped);
    assert.equal(second.repos[0].sha, first.sha);
  });

  test('a main repository that cannot be pinned throws and leaves no copies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pinjob-'));
    const web = repoWith(dir, 'tienda-web', { 'CLAUDE.md': '# web\n' });
    g(web, 'remote', 'set-url', 'origin', join(dir, 'gone.git'));
    g(web, 'update-ref', '-d', 'refs/remotes/origin/main');
    const jobDir = join(dir, 'job');
    assert.throws(() => pinJob({ dir: jobDir, jobId: 'j-1', repos: [{ name: 'tienda-web', checkout: web, remote: 'origin', branch: 'main' }] }));
    assert.ok(!existsSync(join(jobDir, 'guidance')));
  });
});

describe('the pin is kept', { concurrency: true }, () => {
  test('revise-spec keeps the pinned commit and its copies', async () => {
    const t = setup();
    commitGuides(t);
    writeFileSync(join(t.root, 'factory/config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(t.root, 'factory/config.json'), 'utf8')), spec_review: false }, null, 2));
    writeFileSync(join(t.root, 'factory/config.local.json'), JSON.stringify({ spec_review: ['high'] }));
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high'));
    ok(t, await t.job(id, 'to', 'spec'));
    const pinned = t.json(id).guidance;
    t.write(id, 'spec.md', SPEC);
    ok(t, await t.job(id, 'to', 'spec-review'));
    put(t.root, 'CLAUDE.md', '# Moved\n');
    git(t.root, 'commit', '-qam', 'move');
    git(t.root, 'push', '-q', 'origin', 'main');
    const notes = join(t.dir, 'notes.txt');
    writeFileSync(notes, 'Please cover the empty cart.\n');
    ok(t, await t.job(id, 'revise-spec', '--notes-file', notes));
    assert.equal(t.json(id).stage, 'spec');
    assert.deepEqual(t.json(id).guidance, pinned);
    assert.match(readFileSync(join(t.root, 'factory/jobs', id, 'guidance.md'), 'utf8'), /^# Guidance for job /);
  });

  test('promote keeps the pinned commit', async () => {
    const t = lane.setup();
    const id = await lane.xsToBuild(t);
    const pinned = t.json(id).guidance;
    assert.ok(pinned.sha);
    t.write(id, 'build.md', 'STATUS: BLOCKED\n\nNeeds a new file.\n');
    ok(t, await t.job(id, 'promote'));
    assert.equal(t.json(id).stage, 'spec');
    assert.deepEqual(t.json(id).guidance, pinned);
  });
});
