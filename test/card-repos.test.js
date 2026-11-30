// The A3 card: an avatar in the corner instead of the text chip, the title cut to 3 lines, the repository list of a multi-repository
// job (the word table of design A3-J, from `repoStatus`), and the read-only card of another factory's job.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { cardHtml, cornerAvatarsHtml, repoListHtml, repoWord } from '../factory/job-card.js';
import { repoStatus } from '../factory/job-repos.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const i18n = JSON.parse(dashboardSource().match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const ES = i18n.es;
const REPO = 'https://github.com/acme/web';

const entry = (name, extra = {}) => ({ name, slug: `acme/${name}`, main: name === 'web', role: name === 'web' ? 'main' : 'related', pr: null, gate: null, checks: name === 'web' ? 'factory' : 'generated', merged: false, ...extra });
const multi = (stage, repos, extra = {}) => ({ id: '312-pay', issue: 312, title: 'Show the payment', stage, round: 1, max_rounds: 3, updated: '2026-11-30T11:58:00Z', repos, ...extra });
/** The rows of the repository list: [name, word, dot class]. */
const rows = (html) => [...html.matchAll(/<span class="rr[^"]*" data-repo="([^"]*)"><span class="rd ?([^"]*)" aria-hidden="true">(?:\d)?<\/span><b[^>]*>[^<]*<\/b><i class="t-\w+"(?: title="[^"]*")?>([^<]*)<\/i>/g)].map((m) => [m[1], m[3], m[2].trim()]);

describe('the word table of a repository, stage by stage (A3-J)', () => {
  const repos = [entry('api'), entry('web'), entry('docs')];

  test('build: before the one being built "ready", at it "building", after it "later"', () => {
    const job = multi('build', repos, { building: { repo: 'web' } });
    assert.deepEqual(rows(repoListHtml(job, T)), [['api', 'ready', 'ok'], ['web', 'building', 'run'], ['docs', 'later', '']]);
    assert.deepEqual(rows(repoListHtml(multi('build', repos, { building: { repo: 'api' } }), ES)), [['api', 'construyendo', 'run'], ['web', 'después', ''], ['docs', 'después', '']]);
    assert.deepEqual(rows(repoListHtml(multi('build', repos, { building: { repo: 'docs' } }), ES)).map((r) => r[1]), ['listo', 'listo', 'construyendo']);
  });

  test('gate: PASS says checks (or generated checks), FAIL says it failed, otherwise running', () => {
    // The main repository's own verdict is the job's (`gate` at the top level).
    const job = multi('gate', [entry('api', { gate: 'PASS', checks: 'factory' }), entry('web'), entry('docs', { gate: 'PASS', checks: 'generated' }), entry('infra')], { gate: 'FAIL' });
    assert.deepEqual(rows(repoListHtml(job, ES)).map((r) => r.slice(1)), [['checks ✓', 'chk'], ['checks ✗', 'bad'], ['generados ✓', 'chk'], ['corriendo', 'run']]);
    assert.equal(rows(repoListHtml(multi('gate', [entry('api', { gate: 'PASS', checks: 'none' }), entry('web')]), ES))[0][1], 'sin verificación');
    assert.equal(rows(repoListHtml(multi('gate', [entry('api'), entry('web')], { gate: 'PASS' }), ES))[1][1], 'checks ✓', 'the main repository says its checks, with no PR yet');
  });

  test('review and approve: "checks ✓ · PR #n"', () => {
    for (const stage of ['review', 'approve']) {
      const job = multi(stage, [entry('web'), entry('docs', { pr: 23, gate: 'PASS' })], { pr: 319, gate: 'PASS' });
      assert.deepEqual(rows(repoListHtml(job, ES)).map((r) => r.slice(1)), [['checks ✓ · PR #319', 'chk'], ['checks ✓ · PR #23', 'chk']], stage);
    }
  });

  test('awaiting-merge: ordered; the others "te toca", the main one "la factory, al final" (or "te toca" with auto_merge off), merged "mergeado"', () => {
    const job = multi('awaiting-merge', [entry('api', { pr: 11 }), entry('web'), entry('docs', { pr: 13, merged: true })], { pr: 12 });
    const html = repoListHtml(job, ES);
    assert.deepEqual([...html.matchAll(/<i class="t-\w+"(?: title="[^"]*")?>([^<]*)<\/i>/g)].map((m) => m[1]), ['te toca · PR #11', 'la factory, al final · PR #12', 'mergeado']);
    assert.match(html, /<span class="rd ord" aria-hidden="true">1<\/span>/);
    assert.match(html, /<span class="rd ord" aria-hidden="true">2<\/span>/);
    assert.doesNotMatch(html, /<span class="rd ord"[^>]*>3<\/span>/, 'a merged repository has no turn left');
    assert.deepEqual([...repoListHtml(job, ES, { autoMerge: false }).matchAll(/<i class="t-\w+"(?: title="[^"]*")?>([^<]*)<\/i>/g)].map((m) => m[1]), ['te toca · PR #11', 'te toca · PR #12', 'mergeado']);
  });

  test('merged: every repository "mergeado"', () => {
    const job = multi('merged', [entry('api', { pr: 11, merged: true }), entry('web')], { pr: 12 });
    assert.deepEqual(rows(repoListHtml(job, ES)).map((r) => r.slice(1)), [['mergeado', 'ok'], ['mergeado', 'ok']]);
  });

  test('needs-human keeps the last known word and the PR; with none known, only the PR', () => {
    const job = multi('needs-human', [entry('api', { pr: 11, gate: 'PASS' }), entry('web'), entry('docs', { gate: 'FAIL' }), entry('infra')]);
    assert.deepEqual(rows(repoListHtml(job, T)).map((r) => r[1]), ['checks ✓ · PR #11', '', 'checks ✗', '']);
    const stuck = multi('needs-human', [entry('api', { pr: 11 }), entry('web')]);
    assert.equal(repoWord(stuck, repoStatus(stuck, entry('api', { pr: 11 })), T), 'PR #11', 'the stage name is not a word of a repository: only its PR is said');
  });

  test('a single-repository job has no list, and a plan that is not yet repos (spec-review) has none either', () => {
    assert.equal(repoListHtml({ id: '1-a', stage: 'build' }, T), '');
    assert.equal(repoListHtml({ id: '1-a', stage: 'spec-review', plan: { repositories: [{ name: 'api' }, { name: 'web' }] } }, T), '');
  });

  test('every status word has a translation in en, es and pt', () => {
    const words = ['rrBuilding', 'rrReady', 'rrLater', 'rrRunning', 'rrChecksOk', 'rrChecksFail', 'rrGeneratedOk', 'rrNoVerification', 'rrYours', 'rrFactoryLast', 'rrMerged', 'rrWithPr', 'rrAria'];
    for (const lang of ['en', 'es', 'pt']) for (const key of words) assert.ok(i18n[lang][key], `${lang}.${key}`);
  });

  test('the names and words are escaped', () => {
    const job = multi('build', [entry('<img src=x onerror=1>'), entry('web')], { building: { repo: 'web' } });
    const html = repoListHtml(job, T);
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img/);
  });
});

describe('the avatar in the corner', () => {
  test('one lit avatar for an agent that works, in its colour, titled; none for a job that no agent works on', () => {
    const html = cornerAvatarsHtml({ stage: 'build' }, T);
    assert.match(html, /^<span class="cav" style="--c: #f59e0b" data-agent="builder" title="Builder working"><\/span>$/);
    assert.equal(cornerAvatarsHtml({ stage: 'merged' }, T), '');
    assert.equal(cornerAvatarsHtml({ stage: 'needs-human' }, T), '');
    assert.match(cornerAvatarsHtml({ stage: 'spec' }, ES), /title="Spec writer trabajando"/);
  });

  test('two lenses stack in the corner', () => {
    const html = cornerAvatarsHtml({ stage: 'review', reviews: { code: 'pending', ui: 'pending', ux: 'PASS' } }, T);
    assert.match(html, /^<span class="cavs">/);
    assert.equal(html.match(/class="cav"/g).length, 2);
    assert.match(html, /Code reviewer working/);
    assert.match(html, /UI reviewer working/);
  });

  test('the job that holds the checks slot gets the round green avatar', () => {
    assert.match(cornerAvatarsHtml({ stage: 'gate' }, T, { checking: true }), /class="cav chk"/);
    assert.equal(cornerAvatarsHtml({ stage: 'gate' }, T), '');
  });
});

describe('the card', () => {
  const ctx = { T, repoUrl: REPO };

  test('the corner avatar replaces the text chip: no .agents row any more', () => {
    const html = cardHtml({ id: '6-a', issue: 6, title: 'Audit log', stage: 'build', round: 1 }, ctx);
    assert.match(html, /<span class="cav"/);
    assert.doesNotMatch(html, /class="agents"|class="agent"/);
    assert.match(html, /class="card running"/);
  });

  test('the title carries its full text for the tooltip (the clamp to 3 lines is the style) and is escaped', () => {
    const long = 'Migrar el índice de búsqueda del catálogo a Elasticsearch 8 con sinónimos por país, por idioma y por temporada';
    assert.match(cardHtml({ id: '1-a', title: long, stage: 'spec' }, ctx), new RegExp(`<span class="title" title="${long}">${long}</span>`));
    assert.doesNotMatch(cardHtml({ id: '1-a', title: '<img src=x onerror=1>', stage: 'spec' }, ctx), /<img/);
    const css = readFileSync(new URL('../factory/dashboard.css', import.meta.url), 'utf8');
    assert.match(css, /\.card \.open \.title \{[^}]*-webkit-line-clamp: 3/);
  });

  test('a card of another factory is dashed with its tag, and its open button is off', () => {
    const html = cardHtml({ id: '081-tax', issue: 81, title: 'Validate the CUIT', stage: 'spec' }, { ...ctx, openable: false, roTag: 'api · own factory · read-only' });
    assert.match(html, /class="card running ro"/);
    assert.match(html, /<span class="ro-tag" title="api · own factory · read-only">api · own factory · read-only<\/span>/);
    assert.match(html, /<button class="open"[^>]* disabled>/);
  });

  test('the alert ring: needs-human, and awaiting-merge when a person must merge', () => {
    assert.match(cardHtml({ id: '1-a', stage: 'needs-human' }, ctx), /class="card alert"/);
    assert.match(cardHtml({ id: '1-a', stage: 'awaiting-merge', pr: 5 }, ctx), /class="card alert"/);
    const factoryOnly = multi('awaiting-merge', [entry('api', { merged: true }), entry('web', { pr: 12 })]);
    assert.doesNotMatch(cardHtml(factoryOnly, ctx), /class="card alert"/);
    assert.doesNotMatch(cardHtml({ id: '1-a', stage: 'build' }, ctx), /alert/);
  });

  test('the commands to act on a parked job are in the drawer summary; the card keeps one muted line', () => {
    const parked = { id: '9-a', issue: 9, stage: 'needs-human', pr: 3 };
    assert.doesNotMatch(cardHtml(parked, ctx), /class="cmd"/);
    assert.match(cardHtml(parked, ctx), /<span class="note muted">merge the PR to approve, or rework it<\/span>/);
    assert.match(cardHtml(parked, { ...ctx, detail: true }), /<code class="cmd">\/eminzo-factory rework 9<\/code>/);
    assert.match(cardHtml({ id: '8-a', issue: 8, stage: 'spec-review' }, { ...ctx, detail: true }), /approve-spec 8[\s\S]*revise-spec 8 &lt;notes&gt;/);
    assert.doesNotMatch(cardHtml({ id: '8-a', issue: 8, stage: 'spec-review' }, ctx), /approve-spec/);
    assert.match(cardHtml({ ...parked, note: 'escalated by the approver' }, ctx), /<div class="note">escalated by the approver<\/div>/);
  });

  test('the round chips are in the drawer summary, not on the board card', () => {
    const job = { id: '4-a', stage: 'review', round: 2, gate: 'PASS', reviews: { code: 'PASS' }, history: [{ gate: 'FAIL', reviews: {} }] };
    assert.doesNotMatch(cardHtml(job, ctx), /class="rounds"/);
    assert.match(cardHtml(job, { ...ctx, detail: true }), /class="rounds"/);
  });

  test('the footer: cost and time on the left, round and age on the right; a hit card is lit', () => {
    const html = cardHtml({ id: '1-a', stage: 'build', round: 1, max_rounds: 3, cost_usd: 0.85, started: '2026-11-30T11:00:00Z', updated: '2026-11-30T11:58:00Z' }, { ...ctx, hit: true });
    assert.match(html, /<div class="meta"><span class="cost-time">[\s\S]*\$0\.85[\s\S]*<span class="when">round 1\/3 · /);
    assert.match(html, /class="card running hit"/);
    assert.match(html, /data-ref="1-a"/);
    assert.match(cardHtml({ id: '1-a', repository: 'acme/web', stage: 'build' }, ctx), /data-ref="acme\/web:1-a"/);
  });

  test('a single-repository job (N=1) renders as before: no repository list', () => {
    const html = cardHtml({ id: '1-a', issue: 1, title: 'Plain', stage: 'gate', gate: 'PASS', pr: 4 }, ctx);
    assert.doesNotMatch(html, /class="repos"/);
    assert.match(html, /<a class="link" href="https:\/\/github\.com\/acme\/web\/issues\/1"/);
    assert.match(html, /PR #4/);
  });

  test('a multi-repository card lists its repositories between the links and the footer', () => {
    const html = cardHtml(multi('build', [entry('api'), entry('web'), entry('docs')], { building: { repo: 'api' } }), ctx);
    assert.ok(html.indexOf('class="links"') < html.indexOf('class="repos"') && html.indexOf('class="repos"') < html.indexOf('class="meta"'));
    assert.equal(html.match(/class="rr/g).length, 3);
  });
});
