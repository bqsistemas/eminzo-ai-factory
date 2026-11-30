// The files of a multi-repository job: one checks report per repository and round, and the files a retried gate and the merge keep.
// They are allowlisted by the drawer exactly like the job's own files: no free path ever reaches a request.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { artifactFiles, isSafeJobId, jobFiles, repoFiles, repoSlug } from '../factory/job-files.js';
import { nameSlug } from '../factory/lib/repos.js';

const entry = (name, extra = {}) => ({ name, slug: `acme/${name}`, main: name === 'web', pr: null, gate: null, merged: false, ...extra });
const multi = (extra = {}) => ({ id: '312-pay', issue: 312, stage: 'gate', round: 2, history: [{ gate: 'FAIL' }, {}], repos: [entry('api'), entry('web'), entry('Docs Site')], ...extra });

describe('the per-repository files of a job with several repositories', () => {
  test('the slug is the one the engine writes the report with', () => {
    for (const name of ['api', 'Docs Site', 'tienda-web', 'Ñandú', '../../etc', '', 'a/b', '..']) assert.equal(repoSlug(name), nameSlug(name), JSON.stringify(name));
  });

  test('every round has checks-<slug>.md next to checks.md, and the merge has merge-checks-<slug>.md', () => {
    const files = artifactFiles(multi());
    for (const round of [1, 2]) for (const slug of ['api', 'web', 'docs-site']) assert.ok(files.includes(`round-${round}/checks-${slug}.md`), `round-${round}/checks-${slug}.md`);
    for (const slug of ['api', 'web', 'docs-site']) assert.ok(files.includes(`merge-checks-${slug}.md`), slug);
    assert.ok(files.includes('round-1/checks.md') && files.includes('merge-checks.md'));
  });

  test('a retried gate keeps gate-fail-<k>-<slug>.md of the round it ran in, for as many retries as the job used', () => {
    const files = artifactFiles(multi({ gate_retries: 2 }));
    for (const k of [1, 2]) assert.ok(files.includes(`round-2/gate-fail-${k}-api.md`), `k=${k}`);
    assert.ok(!files.includes('round-2/gate-fail-3-api.md'));
    assert.ok(!artifactFiles(multi()).some((f) => f.includes('gate-fail')), 'no retry, no file');
    assert.ok(artifactFiles(multi({ gate_retries: 9999 })).filter((f) => f.includes('gate-fail')).length <= 30, 'bounded');
  });

  test('a job of one repository has no per-repository file: its drawer is unchanged', () => {
    const one = { id: '312-pay', stage: 'review', round: 1, history: [{}] };
    assert.deepEqual(artifactFiles(one), artifactFiles({ ...one, repos: [entry('web', { main: true })] }));
    assert.ok(!artifactFiles(one).some((f) => /checks-|merge-checks-/.test(f)));
    assert.deepEqual(jobFiles(one), artifactFiles(one));
    assert.deepEqual(repoFiles(one, 'web'), []);
  });

  test('jobFiles leaves out what belongs to one repository; repoFiles has only that repository, newest round last', () => {
    const job = multi({ gate_retries: 1 });
    assert.ok(jobFiles(job).includes('round-2/checks.md'));
    assert.ok(!jobFiles(job).some((f) => /checks-|merge-checks-|gate-fail/.test(f)));
    assert.deepEqual(repoFiles(job, 'Docs Site'), ['round-1/checks-docs-site.md', 'round-2/checks-docs-site.md', 'round-2/gate-fail-1-docs-site.md', 'merge-checks-docs-site.md']);
    assert.deepEqual(repoFiles(job, 'nope'), []);
    assert.ok(repoFiles(job, 'api').every((f) => artifactFiles(job).includes(f)), 'a tab only opens allowlisted files');
  });

  test('a repository name can never put a path, a dot or a slash in a file name', () => {
    const job = multi({ repos: [entry('api'), entry('../../etc/passwd'), entry('a\\b%2e')] });
    for (const file of artifactFiles(job)) {
      assert.ok(!file.split('/').includes('..'), file);
      assert.match(file, /^(?:round-\d{1,2}\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.md$|^round-\d{1,2}\/[a-z0-9-]+\.md$/i, file);
    }
    assert.ok(isSafeJobId('312-pay'));
    assert.ok(!isSafeJobId('../312-pay') && !isSafeJobId('312-pay/../x'));
  });

  test('a job with no repository in its plan only, at spec-review, has none either', () => {
    const job = { id: '335-wish', stage: 'spec-review', round: 1, history: [], plan: { repositories: [{ name: 'web' }, { name: 'api' }] } };
    assert.ok(!artifactFiles(job).some((f) => /checks-/.test(f)));
  });
});
