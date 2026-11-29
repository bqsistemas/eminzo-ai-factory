// The links of a job: a hosted part lives in the repository it changes (its pull request) but belongs to the task of the
// repository that runs it (its issue). Neither may ever point at the other repository's number.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { linkLabel, linkTargets, linksHtml } from '../factory/activity.js';
import { githubLinks } from '../factory/pipeline-canvas.js';

const MAIN = 'https://github.com/acme/tienda-web';
const DOCS = 'https://github.com/acme/docs';
const hosted = { id: '312-hosted-docs', issue: 312, pr: 41, executed_by: 'acme/tienda-web', hosted: { repo: 'acme/docs', name: 'docs' } };
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

describe('a hosted job links to its pull request in the related repository and to its task in the main one', () => {
  for (const [scope, repo] of [['repository scope', MAIN], ['product scope', DOCS]]) {
    test(`${scope}: PR in docs, task in tienda-web, never a main pull request with that number`, () => {
      const html = linksHtml(hosted, repo);
      assert.deepEqual(hrefs(html), [`${DOCS}/pull/41`, `${MAIN}/issues/312`]);
      assert.ok(!html.includes(`${MAIN}/pull/`), 'no main-repository pull request');
      assert.ok(!html.includes(`${DOCS}/issues/`), 'no related-repository issue');
      assert.match(html, /PR #41 in docs/);
      assert.match(html, /Task #312 in tienda-web/);
    });
  }

  test('githubLinks (the pipeline inspector) agrees', () => {
    for (const repo of [MAIN, DOCS]) {
      assert.deepEqual(githubLinks(hosted, repo).map((l) => l.href), [`${DOCS}/pull/41`, `${MAIN}/issues/312`]);
    }
  });

  test('the labels come from the dictionary when one is given', () => {
    const T = { linkPrIn: 'PR #{n} en {repo}', linkTaskIn: 'Tarea #{n} en {repo}' };
    const html = linksHtml(hosted, MAIN, T);
    assert.match(html, /PR #41 en docs/);
    assert.match(html, /Tarea #312 en tienda-web/);
  });

  test('a hosted job without a pull request has only its task link', () => {
    assert.deepEqual(hrefs(linksHtml({ ...hosted, pr: null }, MAIN)), [`${MAIN}/issues/312`]);
  });

  test('slugs that are not owner/name give no link at all', () => {
    for (const bad of [{ executed_by: 'x/../y' }, { hosted: { repo: 'acme/docs"><img>' } }, { executed_by: 'javascript:1' }]) {
      const html = linksHtml({ ...hosted, ...bad }, MAIN);
      assert.ok(!html.includes('<img'), JSON.stringify(bad));
      for (const href of hrefs(html)) assert.match(href, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+$/);
    }
  });
});

describe('a hosted job never falls back to the links of the repository it is shown under', () => {
  test('no runner: only the pull request in the related repository, never a main pull request or issue', () => {
    for (const repo of [MAIN, DOCS]) {
      for (const runner of [null, undefined, 'x/../y']) {
        const html = linksHtml({ ...hosted, executed_by: runner }, repo);
        assert.deepEqual(hrefs(html), [`${DOCS}/pull/41`], String(runner));
      }
    }
  });

  test('no valid hosted repository and no runner: no link at all', () => {
    for (const bad of ['a/..', '../b', './.', 'nonsense', null]) {
      assert.deepEqual(linkTargets({ ...hosted, executed_by: null, hosted: { repo: bad } }, MAIN), [], String(bad));
    }
  });

  test('a hosted repository that is not valid gives no pull request, the task stays', () => {
    assert.deepEqual(hrefs(linksHtml({ ...hosted, hosted: { repo: 'a/..' } }, MAIN)), [`${MAIN}/issues/312`]);
  });

  test('a slug with a segment made only of dots is refused', () => {
    for (const bad of ['a/..', '../a', 'a/.', './a', '.../a']) assert.deepEqual(linkTargets({ issue: 1, executed_by: bad, hosted: { repo: 'acme/docs' } }, MAIN).filter((t) => t.kind === 'task'), [], bad);
    assert.equal(linkTargets({ issue: 1, hosted: { repo: 'acme/docs.v2' }, pr: 3, executed_by: 'acme/web' }, MAIN)[0].href, 'https://github.com/acme/docs.v2/pull/3');
  });
});

describe('an ordinary job keeps its links', () => {
  test('issue and pull request of the given repository, labelled as before', () => {
    const html = linksHtml({ issue: 12, pr: 31 }, MAIN);
    assert.deepEqual(hrefs(html), [`${MAIN}/issues/12`, `${MAIN}/pull/31`]);
    assert.match(html, /Issue #12/);
    assert.match(html, /PR #31/);
  });

  test('named: the repository is said in the label (a job of another repository)', () => {
    const targets = linkTargets({ issue: 74, pr: 76 }, 'https://github.com/acme/pagos-api', { named: true });
    assert.deepEqual(targets.map((t) => linkLabel(t)), ['Issue #74 in pagos-api', 'PR #76 in pagos-api']);
  });

  test('origin: the task of the repository that delegated it comes after', () => {
    const job = { issue: 74, origin: { repo: 'acme/tienda-web', issue: 312 } };
    const targets = linkTargets(job, 'https://github.com/acme/pagos-api', { named: true, origin: true });
    assert.deepEqual(targets.map((t) => [linkLabel(t), t.href]), [
      ['Issue #74 in pagos-api', 'https://github.com/acme/pagos-api/issues/74'],
      ['Task #312 in tienda-web', `${MAIN}/issues/312`],
    ]);
    assert.deepEqual(linkTargets({ issue: 74, origin: { repo: 'acme/pagos-api', issue: 5 } }, 'https://github.com/acme/pagos-api', { origin: true }).map((t) => t.kind), ['issue'], 'no task link to itself');
  });
});
