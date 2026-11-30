// The tasks view as design boards B and B2 draw it: the track, the status line, the KPI strip, the banners, the inbox ordered by
// impact, the grid, loose jobs and the right column. Pure helpers of factory/cross-repo-view.js over the real answer of crossRepoTasks.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { attentionOf, brandName, contextOf, impactOrder, kpisOf, statusOf, tasksViewHtml, trackOf } from '../factory/cross-repo-view.js';
import { crossRepoTasks } from '../factory/lib/state/cross-repo.js';
import { NOW, tiendaFixture } from './helpers/tienda-fixture.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);

const real = (scenario = 'working') => {
  const f = tiendaFixture(scenario);
  return crossRepoTasks(f.root, { env: f.env, now: NOW });
};
const part = (view, issue, job) => view.tasks.find((t) => t.origin.issue === issue).parts.find((p) => p.job === job);
const byJob = (view, issue, job) => ({ part: part(view, issue, job), task: view.tasks.find((t) => t.origin.issue === issue) });
/** The markup of the card of task `issue`. */
const card = (html, issue) => {
  const start = html.indexOf(`<section class="req" data-repo="acme/web" data-issue="${issue}"`);
  return html.slice(start, html.indexOf('</section>', start));
};
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('trackOf: seven segments, done before the stage, the stage as now, wait or you', () => {
  const p = (extra) => ({ stage: 'build', waits: [], working: true, approved: false, ...extra });
  test('a working part is done up to its stage and now on it', () => {
    assert.deepEqual(trackOf(p({ stage: 'build' })), ['done', 'done', 'now', '', '', '', '']);
    assert.deepEqual(trackOf(p({ stage: 'gate' })), ['done', 'done', 'done', 'now', '', '', '']);
    assert.deepEqual(trackOf(p({ stage: 'review' })), ['done', 'done', 'done', 'done', 'now', '', '']);
  });
  test('a part that waits for another repository is amber on its stage', () => {
    assert.deepEqual(trackOf(p({ stage: 'spec', working: false, waits: [{ state: 'waiting' }] })), ['done', 'wait', '', '', '', '', '']);
  });
  test('what waits on a person is orange: needs info on Intake, awaiting merge on Merge, needs human where it parked', () => {
    assert.deepEqual(trackOf(p({ stage: 'needs-info', working: false })), ['you', '', '', '', '', '', '']);
    assert.deepEqual(trackOf(p({ stage: 'awaiting-merge', working: false })), ['done', 'done', 'done', 'done', 'done', 'done', 'you']);
    assert.deepEqual(trackOf(p({ stage: 'needs-human', working: false, parked_from: 'review' })), ['done', 'done', 'done', 'done', 'you', '', '']);
    assert.deepEqual(trackOf(p({ stage: 'spec-review', working: false })), ['done', 'you', '', '', '', '', '']);
  });
  test('merged is all done; rejected is empty; an unknown stage never throws', () => {
    assert.deepEqual(trackOf(p({ stage: 'merged', working: false })), Array(7).fill('done'));
    assert.deepEqual(trackOf(p({ stage: 'rejected', working: false })), Array(7).fill(''));
    assert.equal(trackOf({ stage: '<x>' }).length, 7);
    assert.equal(trackOf(null).length, 7);
    // names of Object.prototype are not stages
    assert.deepEqual(trackOf({ stage: 'constructor' }), Array(7).fill(''));
    assert.deepEqual(trackOf({ stage: 'needs-human', parked_from: 'constructor' }), ['done', 'done', 'you', '', '', '', ''], 'it parks at build, as for an unknown stage');
    assert.deepEqual(trackOf({ stage: 'build', parked_from: 'toString' }), ['done', 'done', 'now', '', '', '', '']);
  });
});

describe('statusOf: a bold line and a small one', () => {
  const T = i18n.en;
  const status = (view, issue, job) => { const { part: pt, task } = byJob(view, issue, job); return statusOf(pt, { task, view, T }); };
  test('a working part says its stage, round and who works', () => {
    const view = real();
    assert.deepEqual(status(view, 312, '074-payment-detail'), { title: 'Build · round 1 of 3', sub: 'Builder working · 3 h 39 min', tone: '' });
    assert.equal(status(view, 318, '318-origin').sub.startsWith('Code reviewer working'), true);
    assert.deepEqual(status(real(), 312, '074-payment-detail').tone, '');
  });
  test('a gate has no agent: checks running', () => {
    const view = real();
    const gate = statusOf(view.loose_jobs[0], { task: null, view, T });
    assert.equal(gate.title, 'Gate · round 1 of 3');
    assert.match(gate.sub, /^Checks running · /);
  });
  test('waiting for another repository: the step to wait for, then why it is idle', () => {
    const view = real();
    const web = status(view, 312, '312-origin');
    assert.deepEqual([web.title, web.tone], ['Waits for step 1', 'wait']);
    assert.match(web.sub, /^Plan approved · no agent · /);
    const docs = status(view, 312, '312-hosted-docs');
    assert.match(docs.sub, /^No agent · /);
  });
  test('waiting for a part that waits for a merge says it continues when that PR is merged', () => {
    const view = real('waiting');
    assert.deepEqual(status(view, 312, '312-origin'), { title: 'Waits for step 1', sub: 'Continues on its own when PR #76 is merged', tone: 'wait' });
  });
  test('what waits on a person: merge, answer, decide', () => {
    const view = real('waiting');
    assert.deepEqual(status(view, 312, '074-payment-detail'), { title: 'PR #76 needs a merge', sub: 'Awaiting merge · approved 3 h ago', tone: 'you' });
    const answer = status(view, 318, '080-email');
    assert.deepEqual([answer.title, answer.tone, answer.sub], ['An answer is missing', 'you', 'Needs info · in issue #80']);
    const decide = status(view, 318, '318-origin');
    assert.deepEqual([decide.title, decide.tone], ['A decision is needed', 'decide']);
    assert.equal(decide.sub, 'Needs human · round 3 of 3');
    const hosted = status(view, 318, '318-hosted-docs');
    assert.deepEqual([hosted.title, hosted.sub], ['PR #23 needs a merge', 'A person from docs merges it']);
  });
  test('it never throws on a hostile or empty part', () => {
    assert.doesNotThrow(() => statusOf({}, { task: null, view: null, T }));
    assert.doesNotThrow(() => statusOf(null, { T }));
  });
});

describe('impactOrder, kpisOf, attentionOf', () => {
  test('the inbox is ordered by what it unblocks, then a part that cannot go on before a merge nobody waits for, then the oldest', () => {
    const view = real('waiting');
    const rows = impactOrder(view);
    assert.deepEqual(rows.map((r) => [r.item.kind, r.item.repository]), [['merge', 'acme/api'], ['answer', 'acme/api'], ['decide', 'acme/web'], ['merge', 'acme/docs']]);
    assert.deepEqual(rows.map((r) => r.task.origin.issue), [312, 318, 318, 318]);
  });
  test('board B: 2 tasks, 4 jobs working, 2 waiting for another repository, none for a person, 3 agents', () => {
    assert.deepEqual(kpisOf(real()), { tasks: 2, working: 4, repoWait: 2, person: 0, agents: 3 });
  });
  test('board B2: nobody works, 4 wait for a person', () => {
    assert.deepEqual(kpisOf(real('waiting')), { tasks: 2, working: 0, repoWait: 2, person: 4, agents: 0 });
  });
  test('no machine block: no agents number, never a zero', () => {
    const { machine, ...rest } = real();
    assert.equal(machine !== undefined, true);
    assert.equal(kpisOf(rest).agents, null);
  });
  test('banners: a repository at its limit; a repository without a factory whose parts hold the slots of the main one', () => {
    assert.deepEqual(attentionOf(real()).map((a) => [a.kind, a.repo]), [['limit', 'acme/web'], ['no-factory', 'acme/docs']]);
    assert.deepEqual(attentionOf(real('waiting')), []);
    assert.deepEqual(attentionOf({}), []);
  });
});

describe('contextOf and brandName: the name the header shows', () => {
  test('the main repository of the product, the same in every language and both scopes', () => {
    const view = real();
    assert.deepEqual(contextOf(view.product), { name: 'web' });
    assert.equal(brandName(view.product, 'https://github.com/other/thing', 'AI Software Factory'), 'web');
  });
  test('plain text, never markup', () => {
    const one = { main: 'acme/x<b>', repositories: [{ repo: 'acme/x<b>', role: 'main', checkout: 'ok' }, { repo: 'acme/api', role: 'related', checkout: 'ok' }] };
    assert.equal(contextOf(one).name, 'x<b>');
  });
  test('no product: nothing to show', () => {
    assert.equal(contextOf(null), null);
    assert.equal(contextOf({}), null);
  });
  test('without a product the open repository names the page; without that, the fallback', () => {
    assert.equal(brandName(null, 'https://github.com/example/shop', 'AI Software Factory'), 'shop');
    assert.equal(brandName({}, 'https://github.com/example/shop.git/', 'AI Software Factory'), 'shop');
    assert.equal(brandName(null, 'tienda/tienda-web', 'AI Software Factory'), 'tienda-web');
    assert.equal(brandName(null, null, 'AI Software Factory'), 'AI Software Factory');
    assert.equal(brandName(null, '', 'AI Software Factory'), 'AI Software Factory');
    assert.equal(brandName(null, 42, 'AI Software Factory'), 'AI Software Factory');
  });
});

describe('tasksViewHtml, board B', () => {
  const T = i18n.en;
  const html = () => tasksViewHtml({ view: real(), T, live: 'Live · updated now' });
  test('the view starts at the KPI strip: no title, no switches and no live text of its own (the header carries them)', () => {
    const out = html();
    const order = ['class="kpi"', 'class="attn"', 'class="req"'].map((k) => out.indexOf(k));
    assert.ok(order.every((n) => n >= 0) && order.every((n, i) => i === 0 || n > order[i - 1]), String(order));
    assert.equal(out.trimStart().startsWith('<div class="kpi"'), true);
    for (const gone of ['tasks-head', 'tasks-title', 'tasks-name', 'tseg', 'data-view=', 'data-scope=', 'tasks-live', 'Live · updated now']) {
      assert.ok(!out.includes(gone), gone);
    }
  });
  test('KPI cells and banners read as the board', () => {
    const text = strip(html());
    assert.match(text, /2 Multi-repo tasks in progress/);
    assert.match(text, /4 Jobs working/);
    assert.match(text, /2 Jobs waiting for another repository/);
    assert.match(text, /0 Waiting for a person/);
    assert.match(text, /3 Agents running on this computer/);
    assert.match(text, /web is at its limit 3 of 3 jobs at a time\. The next task waits its turn\. See capacity/);
    assert.match(text, /docs has no factory Its parts are run by web and use its 3-job slots\. A person merges its pull requests\. See repositories/);
  });
  test('one card per task: #N and the title, a chip, "X of Y merged", minutes, cost; no inbox when nobody waits on a person', () => {
    const out = html();
    assert.equal((out.match(/<section class="req"/g) ?? []).length, 3, 'two tasks and the loose jobs');
    assert.ok(!out.includes('class="inbox"'));
    const first = strip(card(out, 312));
    assert.match(first, /#312 Job 312-origin 1 working · 2 waiting 0 of 3 merged/);
    assert.match(first, /\$0\.93/, 'cost: 0.64 + 0.21 + 0.08');
  });
  test('the grid header and one row per part in plan order with a circle, the repository line, the track, the status and the cost', () => {
    const out = html();
    assert.match(strip(out), /Repository Intake Spec Build Gate Review Approve Merge Status Cost/);
    const rows = card(out, 312).split('class="grid part"').slice(1);
    assert.equal(rows.length, 3);
    assert.match(strip(rows[0]), /^[^]*1 api provides · issue #74 .*Build · round 1 of 3 Builder working/);
    assert.match(strip(rows[1]), /2 web main · issue #312 .*Waits for step 1 Plan approved · no agent/);
    assert.match(strip(rows[2]), /2 docs Run by web · no issue .*Waits for step 1 No agent/);
    assert.deepEqual([...rows[0].matchAll(/<i class="([a-z]*)"/g)].map((m) => m[1]), ['done', 'done', 'now', '', '', '', '']);
    assert.deepEqual([...rows[1].matchAll(/<i class="([a-z]*)"/g)].map((m) => m[1]), ['done', 'wait', '', '', '', '', '']);
  });
  test('rows are buttons that carry the raw job id and the repository for the drawer, and the links inside stay links', () => {
    const out = html();
    assert.match(out, /<div class="grid part"[^>]*role="button"[^>]*tabindex="0"[^>]*data-repo="acme\/api"[^>]*data-job="074-payment-detail"/);
    assert.match(out, /href="https:\/\/github\.com\/acme\/api\/issues\/74"/);
    assert.match(out, /href="https:\/\/github\.com\/acme\/web\/pull\/319"/);
  });
  test('a part of a repository with no checkout on this computer is not a button: the issue link and "Not on this computer"', () => {
    const view = real();
    const offline = { ...view, product: { ...view.product, repositories: view.product.repositories.map((r) => (r.repo === 'acme/api' ? { ...r, checkout: 'missing', factory: null } : r)) } };
    const out = tasksViewHtml({ view: offline, T: i18n.en });
    const api = out.split('class="grid part').slice(1).find((r) => /^[^>]*data-repo="acme\/api"/.test(r));
    assert.match(api, /data-openable="false"/);
    assert.doesNotMatch(api, /role="button"|tabindex/);
    assert.match(api, /Not on this computer/);
    assert.match(api, /href="https:\/\/github\.com\/acme\/api\/issues\/74"/);
    assert.match(out, /<div class="grid part"[^>]*role="button"[^>]*data-repo="acme\/web"/, 'the rest still open');
    assert.doesNotMatch(out.split('class="grid part').slice(1).find((r) => /^[^>]*data-repo="acme\/docs"/.test(r)), /data-openable="false"/, 'a hosted part reads from this factory folder');
  });
  test('loose jobs: a section with the same grid, no order circle, the issue and its title', () => {
    const out = html();
    const loose = out.slice(out.lastIndexOf('<section class="req"'));
    assert.match(strip(loose), /Loose jobs 1 in progress No cross-repo task: a single repository, as today/);
    assert.match(strip(loose), /web issue #320 · Job 320-cart .*Gate · round 1 of 3 Checks running/);
    assert.ok(!loose.includes('class="ord"'));
  });
  test('right column: machine, who works now, product repositories', () => {
    const out = html();
    const text = strip(out.slice(out.indexOf('<aside')));
    assert.match(text, /Agents on this machine 3 running no limit · no checks queued/);
    assert.match(text, /web 3 of 3 jobs · 1 is from docs/);
    assert.match(text, /api 1 of 3 jobs/);
    assert.match(text, /docs uses the slots of web/);
    assert.match(text, /Who is working now Builder · api #312 Builder · docs, run by web #318 Code reviewer · web #318 Gate · web · checks #320/);
    assert.match(text, /Product repositories web main api factory active docs no factory · run by web/);
  });
});

describe('tasksViewHtml, board B2', () => {
  const T = i18n.en;
  const out = tasksViewHtml({ view: real('waiting'), T, live: '' });
  test('the inbox sits above the cards with four rows: kind chip, what, where and since, and the action', () => {
    assert.ok(out.indexOf('class="inbox"') > out.indexOf('class="kpi"') && out.indexOf('class="inbox"') < out.indexOf('class="req"'));
    const text = strip(out.slice(out.indexOf('class="inbox"'), out.indexOf('class="req"')));
    assert.match(text, /Waiting for a person · 4 Nothing moves until they are resolved\. What unblocks the most work comes first\./);
    assert.match(text, /Merge PR PR #76 · Job 074-payment-detail Approved\. Unblocks 2 parts of task #312\. api Task #312 · 3 h ago Open PR #76/);
    assert.match(text, /Answer Issue #80 · Job 080-email Asked by the intake of api\. Answer it in the issue\. api Task #318 · 2 h ago Open issue #80/);
    assert.match(text, /Decide #318 · Job 318-origin The job reached the round limit\. Rework it, change the scope or close it\. web Task #318 · 20 min ago View job/);
    assert.match(text, /Merge PR PR #23 · Job 318-hosted-docs Approved\. web ran it, so a person from docs merges it\. It unblocks nobody\. docs Task #318 · 1 h ago Open PR #23/);
    assert.match(out, /class="act pri"[^>]*href="https:\/\/github\.com\/acme\/api\/pull\/76"/);
    assert.match(out, /href="https:\/\/github\.com\/acme\/api\/issues\/80"/);
    assert.match(out, /href="https:\/\/github\.com\/acme\/docs\/pull\/23"/);
    assert.match(out, /<button[^>]*class="act"[^>]*data-open-job[^>]*data-repo="acme\/web"[^>]*data-job="318-origin"/);
  });
  test('KPI: orange 4, and the task chips tell a person from another repository', () => {
    assert.match(out, /<b class="k-person">4<\/b>/);
    const text = strip(out);
    assert.match(text, /#312 .* 1 waits for a person 2 waiting 0 of 3 merged/);
    assert.match(text, /#318 .* 3 wait for a person 0 of 3 merged/);
  });
  test('states: you in orange, decide in red, the amber ones wait for step 1', () => {
    assert.match(out, /<b class="you">PR #76 needs a merge<\/b>/);
    assert.match(out, /<b class="decide">A decision is needed<\/b>/);
    assert.equal((out.match(/<b class="wait">Waits for step 1<\/b>/g) ?? []).length, 2);
    assert.match(out, /<i class="you"><\/i>/);
  });
  test('right column: a free machine says people hold things up; by repository replaces who works', () => {
    const text = strip(out.slice(out.indexOf('<aside')));
    assert.match(text, /Agents on this machine 0 running no checks queued The machine is free\. What holds things up is people, not capacity\./);
    assert.match(text, /By repository web 1 waits for a person api 2 wait for a person docs 1 waits · no factory/);
    assert.ok(!text.includes('Who is working now') && !text.includes('Product repositories'));
    assert.ok(!text.includes('3 of 3 jobs'), 'no capacity lines while the machine is free');
  });
});

describe('robustness', () => {
  const T = i18n.en;
  test('no machine block hides the machine box and the agents KPI, never "0 agents"', () => {
    const { machine, ...rest } = real();
    const out = tasksViewHtml({ view: rest, T });
    assert.ok(!out.includes('Agents on this machine') && !/Agents running on this computer/.test(out));
    assert.match(out, /Who is working now/, 'the rest of the column still shows');
  });
  test('no capacity: no limit banner and no job counts', () => {
    const { capacity, ...rest } = real();
    const out = tasksViewHtml({ view: rest, T });
    assert.ok(!/is at its limit/.test(out) && !/of \d+ jobs/.test(out));
  });
  test('an answer from an engine that sends none of the new fields still renders', () => {
    const old = { schema: 1, product: { main: 'acme/web', repositories: [{ repo: 'acme/web', role: 'main', checkout: 'ok' }, { repo: 'acme/api', role: 'related', checkout: 'ok' }] }, index: { available: true },
      tasks: [{ origin: { repo: 'acme/web', issue: 1, title: 'T' }, status: 'open', parts: [{ repository: 'acme/api', job: '007-x', title: 't', stage: 'build', kind: 'delegated', waits: [], cost_usd: 1, cost_status: 'available' }], inbox: [{ kind: 'merge', repository: 'acme/api', job: '007-x', text: 'English' }], minutes: { elapsed: { work: 5, wait: 70 }, effort: { work: 9, wait: 99 } }, cost_by_repository: [], failures: [], from_this_computer: true }] };
    const out = tasksViewHtml({ view: old, T });
    assert.match(out, /class="req"/);
    assert.ok(!out.includes('English'), 'the engine sentence is never shown');
    assert.ok(!/undefined|NaN|\[object/.test(out));
  });
  test('hostile values never become markup, and no engine sentence is shown', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const view = real('waiting');
    const task = view.tasks[0];
    task.origin.title = evil;
    task.parts[0].title = evil;
    task.parts[0].repository = 'acme/api';
    task.parts[0].job = evil;
    task.inbox[0].text = evil;
    view.product.repositories[1].name = evil;
    const out = tasksViewHtml({ view, T, live: evil });
    assert.ok(!out.includes('<img'), out.slice(out.indexOf('<img') - 50, out.indexOf('<img') + 80));
    assert.ok(!out.includes('onerror=alert(1)>'));
  });
  test('the merge link uses the pull request repository only when it is a valid owner/name', () => {
    const view = real('waiting');
    const merge = view.tasks.flatMap((t) => t.parts).find((p) => p.stage === 'awaiting-merge' && p.kind === 'hosted');
    for (const bad of ['evil host/..', 'a/..', '../b', 'x"><img>/y']) {
      merge.pr_repo = bad;
      const out = tasksViewHtml({ view, T });
      assert.ok(!out.includes(bad.replace(/"/g, '&quot;')) && !out.includes('<img') && !/github\.com\/[^"]*\.\.[^"]*\/pull/.test(out), bad);
    }
    merge.pr_repo = 'acme/docs';
    assert.match(tasksViewHtml({ view, T }), new RegExp(`href="https://github.com/acme/docs/pull/${merge.pr}"`));
  });
  test('it renders in every language with no missing key or unfilled slot', () => {
    for (const lang of ['en', 'es', 'pt']) for (const scenario of ['working', 'waiting']) {
      const out = tasksViewHtml({ view: real(scenario), T: i18n[lang], live: 'x' });
      assert.ok(!/undefined|\{\w+\}|NaN/.test(out), `${lang}/${scenario}: ${(out.match(/.{30}(undefined|\{\w+\}|NaN).{30}/) ?? [''])[0]}`);
    }
  });
  test('es uses the board wording', () => {
    const es = strip(tasksViewHtml({ view: real(), T: i18n.es, live: '' }));
    for (const w of ['Jobs sueltos', 'Espera al paso 1', 'está al tope', 'no tiene la factory', 'Agentes en esta máquina', 'Quién trabaja ahora', 'Repositorios del producto', 'sin tope']) assert.match(es, new RegExp(w), w);
    const waiting = strip(tasksViewHtml({ view: real('waiting'), T: i18n.es, live: '' }));
    assert.match(waiting, /Esperan a una persona · 4/);
  });
});

describe('dictionary', () => {
  const keys = Object.keys(i18n.en).filter((k) => /^(view|tasks)/.test(k));
  test('every view and task key exists, non-empty, in en, es and pt', () => {
    assert.ok(keys.length >= 120, String(keys.length));
    for (const lang of ['en', 'es', 'pt']) for (const key of keys) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
  });
  test('the slots of a sentence are the same in every language', () => {
    const slots = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const key of keys) for (const lang of ['es', 'pt']) assert.equal(slots(i18n[lang][key]), slots(i18n.en[key]), `${lang}.${key}`);
  });
});
