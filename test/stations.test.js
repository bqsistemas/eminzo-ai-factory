// The stations at the head of each lane (design A3, A3-B, A3-E): the model (who works, where, the checks slot, what a person owes),
// the two-line button, the list it opens and the behaviour of that list over stub elements.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { STAGE_COLUMNS } from '../factory/activity.js';
import {
  LENSES, STATIONS, bindStationLists, jobRef, personAction, prsOwed, stationHtml, stationLines, stationListHtml, stationMiniHtml, stationsOf,
} from '../factory/stations.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const i18n = JSON.parse(dashboardSource().match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const ES = i18n.es;

const NOW = Date.parse('2026-11-30T12:00:00Z');
const ago = (m) => new Date(NOW - m * 60000).toISOString();
const job = (id, stage, extra = {}) => ({ id, issue: Number.parseInt(id, 10), title: `Title ${id}`, stage, round: 1, max_rounds: 3, updated: ago(2), stage_since: ago(5), ...extra });
const repos = (...names) => names.map((name, i) => ({ name, slug: `acme/${name}`, main: name === 'web', role: name === 'web' ? 'main' : 'related', pr: null, gate: null, checks: 'factory', merged: false, i }));
const nameOf = (slug) => String(slug).split('/').pop();

describe('the kind of each station', () => {
  test('agents, the machine, a person or nothing, by stage', () => {
    const kinds = Object.fromEntries(STAGE_COLUMNS.map(([stage]) => [stage, STATIONS[stage].kind]));
    assert.deepEqual(kinds, {
      intake: 'agent', 'needs-info': 'person', spec: 'agent', 'spec-review': 'person', build: 'agent', gate: 'machine', review: 'agents',
      approve: 'agent', merging: 'machine', 'awaiting-merge': 'person', 'needs-human': 'person', merged: 'none', rejected: 'none',
    });
  });

  test('the lenses come in one fixed order, with their short pills', () => {
    assert.deepEqual(LENSES.map((l) => l.pill), ['code', 'ui', 'sec', 'ux']);
  });

  test('a stage without a station (Merged, Rejected) has no model', () => {
    const model = stationsOf([job('1-a', 'merged')]);
    assert.equal(model.merged, undefined);
    assert.equal(model.rejected, undefined);
    assert.equal(Object.keys(model).length, 11);
  });
});

describe('who is working', () => {
  test('agents come from the stage; ×N counts them and the repositories read "a · b +N"', () => {
    const jobs = [
      job('1-a', 'build', { repository: 'acme/web' }), job('2-b', 'build', { repository: 'acme/api' }), job('3-c', 'build', { repository: 'acme/docs' }),
      job('4-d', 'build', { repository: 'acme/infra' }),
    ];
    const st = stationsOf(jobs, { nameOf }).build;
    assert.equal(st.working.length, 4);
    assert.deepEqual(stationLines(st, T), { one: 'Builder', n: '×4', two: 'web · api +2' });
    assert.equal(stationLines(stationsOf([], {}).build, T).two, 'free');
  });

  test('without repositories (This repo) the second line lists the issues', () => {
    const st = stationsOf([job('7-a', 'spec'), job('9-b', 'spec')]).spec;
    assert.equal(stationLines(st, T).two, '#7 · #9');
    assert.equal(stationLines(st, ES).two, '#7 · #9');
  });

  test('the builder of a multi-repository job says which repository it is in, "1 of 3"', () => {
    const j = job('312-pay', 'build', { repository: 'acme/web', issue: 312, building: { repo: 'api' }, repos: repos('api', 'web', 'docs') });
    const st = stationsOf([j], { nameOf }).build;
    assert.equal(st.working[0].repo, 'api');
    assert.deepEqual([st.working[0].index, st.working[0].of], [1, 3]);
    assert.deepEqual(stationLines(st, T), { one: 'Builder', n: '×1', two: '#312 · api (1 of 3)' });
    assert.equal(stationLines(st, ES).two, '#312 · api (1 de 3)');
    const next = stationsOf([{ ...j, building: { repo: 'web' } }], { nameOf }).build.working[0];
    assert.deepEqual([next.repo, next.index], ['web', 2]);
    const dflt = stationsOf([{ ...j, building: undefined }], { nameOf }).build.working[0];
    assert.equal(dflt.index, 1, 'without `building`, the first repository that is not merged');
  });

  test('review has a pill per lens in order, lit when it works, with its count; the line counts the working', () => {
    const jobs = [
      job('1-a', 'review', { repository: 'acme/web', reviews: { code: 'pending', ui: 'pending' } }),
      job('2-b', 'review', { repository: 'acme/api', reviews: { code: 'pending', security: 'PASS' } }),
    ];
    const st = stationsOf(jobs, { nameOf }).review;
    assert.deepEqual(st.lenses.map((l) => [l.pill, l.n]), [['code', 2], ['ui', 1], ['sec', 0], ['ux', 0]]);
    const html = stationHtml(st, T);
    assert.match(html, /<span class="lens"><span class="on" style="--c: #60a5fa"[^>]*>code 2<\/span><span class="on"[^>]*>ui<\/span><span title="[^"]*">sec<\/span><span title="[^"]*">ux<\/span><\/span>/);
    assert.match(html, /class="st on solo"/);
    assert.match(html, /3 working · web · api/);
  });

  test('the factory in Merging is a machine with the jobs it merges', () => {
    const st = stationsOf([job('5-a', 'merging', { repository: 'acme/web' })], { nameOf }).merging;
    assert.equal(st.kind, 'machine');
    assert.deepEqual(stationLines(st, T), { one: 'The factory', n: '×1', two: 'web' });
  });
});

describe('the checks station and the slot of the machine', () => {
  const gate = (id, repository, extra = {}) => job(id, 'gate', { repository, gate: 'pending', ...extra });
  const checks = { state: 'busy', holder: { repository: 'acme/web', job: '320-cart', kind: 'gate', started: ago(1) } };

  test('the holder of the slot runs; the other pending jobs queue; one that waits for the base does not', () => {
    const jobs = [gate('320-cart', 'acme/web'), gate('321-x', 'acme/web'), gate('322-y', 'acme/api'), gate('323-z', 'acme/web', { base_wait: {} }), gate('324-w', 'acme/web', { gate: 'PASS' })];
    const st = stationsOf(jobs, { checks, nameOf }).gate;
    assert.deepEqual(st.working.map((w) => w.job.id), ['320-cart']);
    assert.deepEqual(st.queue.map((w) => w.job.id), ['321-x', '322-y']);
    assert.equal(st.slot.busy, true);
    const lines = stationLines(st, T);
    assert.equal(lines.one, 'Checks');
    assert.equal(lines.n, 'running');
    assert.equal(lines.two, 'web · 2 in queue');
  });

  test('the same job id in another repository is not the holder', () => {
    const st = stationsOf([gate('320-cart', 'acme/api')], { checks, nameOf }).gate;
    assert.equal(st.working.length, 0);
    assert.equal(st.queue.length, 1);
  });

  test('a free slot, or nothing in Gate, reads "free"', () => {
    assert.equal(stationLines(stationsOf([], { checks: { state: 'free' } }).gate, T).two, 'free');
  });

  test('when product.json did not answer, the jobs in Gate without a verdict are what runs', () => {
    const st = stationsOf([gate('1-a', undefined), gate('2-b', undefined, { gate: 'FAIL' })]).gate;
    assert.deepEqual(st.working.map((w) => w.job.id), ['1-a']);
    assert.equal(st.slot.known, false);
  });
});

describe('a person: "Te toca · <action>"', () => {
  test('Needs info, Spec review and Needs human say what to do; the station is orange', () => {
    const st = stationsOf([job('1-a', 'needs-info'), job('2-b', 'spec-review'), job('3-c', 'needs-human')]);
    assert.equal(personAction(st['needs-info'], T), 'reply on the issue');
    assert.equal(personAction(st['spec-review'], ES), 'revisar el spec');
    assert.equal(personAction(st['needs-human'], ES), 'decidir');
    const html = stationHtml(st['needs-human'], ES);
    assert.match(html, /class="st you"/);
    assert.match(html, /<b>Te toca · decidir<\/b>/);
  });

  test('Awaiting merge counts the PRs a person must merge: one for a single repository, the open ones the factory does not merge for several', () => {
    const multi = job('312-pay', 'awaiting-merge', { repository: 'acme/web', repos: [{ ...repos('api')[0], pr: 11 }, { ...repos('web')[0], pr: 12 }, { ...repos('docs')[0], pr: 13, merged: true }] });
    assert.equal(prsOwed(job('1-a', 'awaiting-merge')), 1);
    assert.equal(prsOwed(multi), 1, 'api only: web is the factory\'s, docs is merged');
    assert.equal(prsOwed(multi, false), 2, 'with auto_merge off the main one is a person\'s too');
    const st = stationsOf([multi, job('2-b', 'awaiting-merge', { repository: 'acme/web' })], { nameOf })['awaiting-merge'];
    assert.equal(st.person.n, 2);
    assert.equal(personAction(st, ES), 'mergear 2 PR');
    assert.equal(personAction(stationsOf([job('2-b', 'awaiting-merge')])['awaiting-merge'], ES), 'mergear 1 PR');
    assert.match(stationHtml(st, ES), /Te toca · mergear 2 PR/);
  });

  test('when only the factory\'s own PR is left, the station is not orange', () => {
    const only = job('312-pay', 'awaiting-merge', { repos: [{ ...repos('api')[0], merged: true }, { ...repos('web')[0], pr: 12 }] });
    const st = stationsOf([only])['awaiting-merge'];
    assert.equal(st.person.you, false);
    assert.doesNotMatch(stationHtml(st, T), /class="st you"/);
  });
});

describe('the station button', () => {
  const many = ['web', 'api', 'docs', 'catalogo-busqueda-elasticsearch-v2'].map((n, i) => job(`${i + 1}-j`, 'build', { repository: `acme/${n}` }));

  test('two lines at a fixed height: role and ×N, then the repositories; the full text is the tooltip', () => {
    const st = stationsOf(many, { nameOf }).build;
    const html = stationHtml(st, T);
    assert.match(html, /<span class="l1"><b>Builder<\/b><span class="n">×4<\/span><\/span><span class="l2">web · api \+2<\/span>/);
    assert.match(html, /title="Builder · ×4 · web · api \+2"/);
    assert.match(html, /aria-haspopup="dialog" aria-expanded="false"/);
    assert.match(html, /data-station="build"/);
  });

  test('at most 3 stacked avatars, then +N; all lit while they work, one dim when free', () => {
    const lit = stationHtml(stationsOf(many, { nameOf }).build, T);
    assert.equal(lit.match(/class="av on"/g).length, 3);
    assert.match(lit, /<span class="more">\+1<\/span>/);
    const idle = stationHtml(stationsOf([], {}).build, T);
    assert.equal(idle.match(/class="av"/g).length, 1);
    assert.doesNotMatch(idle, /class="av on"/);
    assert.match(idle, /<span class="l2">free<\/span>/);
  });

  test('an open list marks the button expanded', () => {
    assert.match(stationHtml(stationsOf(many, { nameOf }).build, T, { open: 'build' }), /aria-expanded="true"/);
  });

  test('the hits are the cards of the station, by their identity (repository and id)', () => {
    const st = stationsOf(many, { nameOf }).build;
    assert.deepEqual(st.hits, many.map(jobRef));
    assert.match(stationHtml(st, T), /data-hits="acme\/web:1-j acme\/api:2-j/);
  });

  test('every value is escaped', () => {
    const evil = job('1-a', 'build', { repository: 'acme/x', title: '<img src=x onerror=1>' });
    const html = stationHtml(stationsOf([evil], { nameOf: () => '<img src=x onerror=1>' }).build, T) + stationListHtml(stationsOf([evil], { nameOf: () => '<b>x</b>' }).build, T, { now: NOW });
    assert.doesNotMatch(html, /<img/);
    assert.doesNotMatch(html, /<b>x<\/b>/);
  });

  test('a thin lane shows only its avatar or icon: an agent and the checks open a list, a person and the factory do not', () => {
    const st = stationsOf([], {});
    assert.match(stationMiniHtml(st.intake, T), /<button type="button" class="mini" data-station="intake"[^>]*aria-label="Intake · free"/);
    assert.match(stationMiniHtml(st.gate, T), /<button type="button" class="mini" data-station="gate"/);
    assert.match(stationMiniHtml(st['needs-info'], T), /<span class="mini" role="img" aria-label="A person acts here"/);
    assert.match(stationMiniHtml(st.merging, T), /<span class="mini" role="img" aria-label="The factory merges"/);
    assert.equal(stationMiniHtml(undefined, T), '');
  });
});

describe('the list a station opens (A3-E)', () => {
  const jobs = [
    job('312-pay', 'build', { repository: 'acme/web', issue: 312, title: 'Show the payment', building: { repo: 'api' }, repos: repos('api', 'web', 'docs'), stage_since: ago(31) }),
    job('330-cup', 'build', { repository: 'acme/web', issue: 330, title: 'Category coupons', stage_since: ago(6), round: 2 }),
  ];

  test('one row per agent: title, repository, id, minutes and round; a row opens the job', () => {
    const html = stationListHtml(stationsOf(jobs, { nameOf }).build, T, { now: NOW });
    assert.match(html, /<section class="spop" role="dialog" aria-label="Builder · 2 working" data-for="build">/);
    assert.equal(html.match(/<button type="button" class="srow"/g).length, 2);
    assert.match(html, /data-id="312-pay"[^>]*data-openable="true"/);
    assert.match(html, /<b title="Show the payment">Show the payment<\/b><small[^>]*>#312 · now in api · 1 of 3 repos<\/small>/);
    assert.match(html, /<span class="tm">31m<small>round 1\/3<\/small><\/span>/);
    assert.match(html, /<span class="tm">6m<small>round 2\/3<\/small><\/span>/);
    assert.match(html, /<small[^>]*>web · 330-cup<\/small>/);
    assert.match(html, /Its 2 cards are highlighted on the board/);
  });

  test('Spanish, as in the design', () => {
    const html = stationListHtml(stationsOf(jobs, { nameOf }).build, ES, { now: NOW });
    assert.match(html, /Builder · 2 trabajando/);
    assert.match(html, /clic abre el job/);
    assert.match(html, /ronda 1\/3/);
    assert.match(html, /ahora en api · 1 de 3 repos/);
  });

  test('a job of another factory has no drawer here: its row says so and the page ignores its click', () => {
    const html = stationListHtml(stationsOf(jobs, { nameOf }).build, T, { now: NOW, openable: (j) => j.id !== '330-cup' });
    assert.match(html, /data-id="330-cup"[^>]*data-openable="false"/);
  });

  test('a job of another factory that can be read here is openable and its row says it opens read only', () => {
    const html = stationListHtml(stationsOf(jobs, { nameOf }).build, T, { now: NOW, openable: () => true, readOnly: (j) => j.id === '330-cup' });
    assert.match(html, /data-id="330-cup"[^>]*data-openable="true" data-ro="true"/);
    assert.doesNotMatch(html, /data-id="312-pay"[^>]*data-ro/);
  });

  test('the checks list has what runs and the queue of the slot, which is one per machine', () => {
    const gate = (id, repository) => job(id, 'gate', { repository, gate: 'pending' });
    const checks = { state: 'busy', holder: { repository: 'acme/web', job: '320-cart', started: ago(1) } };
    const st = stationsOf([gate('320-cart', 'acme/web'), gate('321-x', 'acme/api')], { checks, nameOf }).gate;
    const html = stationListHtml(st, T, { now: NOW });
    assert.match(html, /Checks · slot 1 of 1/);
    assert.match(html, /<div class="sec">Running<\/div>[\s\S]*320-cart[\s\S]*<div class="sec">In queue<\/div>[\s\S]*321-x/);
    assert.match(html, /one checks slot on this computer/);
    const empty = stationListHtml(stationsOf([gate('320-cart', 'acme/web')], { checks, nameOf }).gate, T, { now: NOW });
    assert.match(empty, /Nobody waits for the slot/);
  });

  test('review has a row per lens: the working ones show their job and the free ones are dim', () => {
    const st = stationsOf([job('318-mail', 'review', { repository: 'acme/web', reviews: { code: 'pending' }, title: 'Receipt by email' })], { nameOf }).review;
    const html = stationListHtml(st, T, { now: NOW });
    assert.match(html, /Reviewers · 1 of 4 working/);
    assert.match(html, /<b title="Receipt by email">Code · Receipt by email<\/b>/);
    assert.equal(html.match(/class="idle"/g).length, 3);
    assert.match(html, /UI · free[\s\S]*Security · free[\s\S]*UX · free/);
  });

  test('a person station lists what waits for them, and since when', () => {
    const st = stationsOf([job('9-q', 'needs-info', { note: 'Which country?', stage_since: ago(90), title: 'Taxes' })])['needs-info'];
    const html = stationListHtml(st, T, { now: NOW });
    assert.match(html, /Your turn · reply on the issue/);
    assert.match(html, /<b title="Taxes">Taxes<\/b><small[^>]*>#9 · Which country\?<\/small>/);
    assert.match(html, /for 1h 30m/);
  });

  test('an empty lane says there is nothing', () => {
    assert.match(stationListHtml(stationsOf([], {}).approve, T, { now: NOW }), /Approver · free[\s\S]*Nothing right now/);
  });

  test('the list opens towards the left in the lanes at the right edge', () => {
    assert.match(stationListHtml(stationsOf([], {}).approve, T, { flip: true }), /class="spop flip"/);
  });
});

// A stub element: attributes, a class set, listeners, a focus record and the `closest` lookup the delegated handlers use.
function el(name, { dataset = {}, parent = null, matches = {} } = {}) {
  const listeners = {};
  const classes = new Set();
  const node = {
    name, dataset, parent, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    closest(selector) {
      for (let n = this; n; n = n.parent) if (selector.split(',').some((s) => n.matches?.[s.trim()])) return n;
      return null;
    },
    matches,
    fire(type, event = {}) {
      const e = { target: this, key: undefined, preventDefault() { e.prevented = true; }, ...event };
      for (let n = this; n; n = n.parent) for (const fn of n.listeners[type] ?? []) fn(e); // events bubble up to the document, as in the page
      return e;
    },
    querySelectorAll: () => [],
    listeners,
  };
  return node;
}

describe('the behaviour of the lists, over stub elements', () => {
  function page() {
    const doc = el('document');
    const board = el('board', { parent: doc });
    const cards = ['a', 'b', 'c'].map((ref) => { const c = el(`card-${ref}`, { dataset: { ref } }); return c; });
    board.querySelectorAll = (sel) => (sel === '.card[data-ref]' ? cards : []);
    const button = el('station', { dataset: { station: 'build', hits: 'a b' }, parent: board, matches: { '[data-station]': true } });
    const inside = el('inside', { parent: el('spop', { parent: board, matches: { '.spop': true } }) });
    const row = el('row', { dataset: { id: '312-pay', openable: 'true' }, parent: board, matches: { '.srow': true } });
    const roRow = el('ro', { dataset: { id: '330-cup', ref: 'acme/api:330-cup', openable: 'true', ro: 'true' }, parent: board, matches: { '.srow': true } });
    const closedRow = el('closed', { dataset: { id: 'x-1', openable: 'false' }, parent: board, matches: { '.srow': true } });
    const outside = el('outside', { parent: doc });
    const state = { open: null, opened: [], focused: [], how: [] };
    bindStationLists({
      board, doc, get: () => state.open, set: (stage) => { state.open = stage; }, openJob: (id, ref, ro) => { state.opened.push(id); state.how.push([ref, ro]); }, focus: (stage) => state.focused.push(stage),
    });
    return { doc, board, cards, button, inside, row, roRow, closedRow, outside, state };
  }

  test('a click on a station opens its list, a second click closes it, and the focus returns to the station', () => {
    const p = page();
    p.button.fire('click');
    assert.equal(p.state.open, 'build');
    p.button.fire('click');
    assert.equal(p.state.open, null);
    assert.deepEqual(p.state.focused, ['build', 'build']);
  });

  test('a click on a row opens the job and closes the list; a job without a drawer here only closes it', () => {
    const p = page();
    p.state.open = 'build';
    p.row.fire('click');
    assert.deepEqual(p.state.opened, ['312-pay']);
    assert.equal(p.state.open, null);
    assert.deepEqual(p.state.focused, ['build'], 'the station has the focus when the drawer opens, so closing the drawer returns to it');
    p.state.open = 'build';
    p.closedRow.fire('click');
    assert.deepEqual(p.state.opened, ['312-pay']);
    assert.equal(p.state.open, null);
  });

  test('a click on the row of a job of another factory opens its read-only drawer', () => {
    const p = page();
    p.state.open = 'build';
    p.roRow.fire('click');
    assert.deepEqual(p.state.opened, ['330-cup']);
    assert.deepEqual(p.state.how, [['acme/api:330-cup', true]]);
  });

  test('Escape closes it, is marked as handled so the drawer behind stays, and returns the focus; closed, it is left alone', () => {
    const p = page();
    p.state.open = 'build';
    const event = p.doc.fire('keydown', { key: 'Escape' });
    assert.equal(p.state.open, null);
    assert.equal(event.prevented, true);
    assert.deepEqual(p.state.focused, ['build']);
    assert.equal(p.doc.fire('keydown', { key: 'Escape' }).prevented, undefined);
    p.state.open = 'build';
    p.doc.fire('keydown', { key: 'Enter' });
    assert.equal(p.state.open, 'build', 'other keys do nothing');
  });

  test('a click outside closes it; a click inside the list or on a station does not', () => {
    const p = page();
    p.state.open = 'build';
    p.doc.fire('click', { target: p.inside });
    assert.equal(p.state.open, 'build');
    p.doc.fire('click', { target: p.button });
    assert.equal(p.state.open, 'build', 'the station has its own handler (it toggles)');
    p.doc.fire('click', { target: p.outside });
    assert.equal(p.state.open, null);
    assert.deepEqual(p.state.focused, [], 'the click already moved the focus where the person pointed');
  });

  test('hover or keyboard focus on a station lights its cards and dims the rest; leaving undoes it; an open list keeps its own', () => {
    const p = page();
    p.button.fire('mouseover');
    assert.equal(p.board.classList.contains('focus'), true);
    assert.deepEqual(p.cards.map((c) => c.classList.contains('hit')), [true, true, false]);
    p.button.fire('mouseout');
    assert.equal(p.board.classList.contains('focus'), false);
    assert.deepEqual(p.cards.map((c) => c.classList.contains('hit')), [false, false, false]);
    p.button.fire('focusin');
    assert.equal(p.board.classList.contains('focus'), true);
    p.button.fire('focusout');
    assert.equal(p.board.classList.contains('focus'), false);
    p.state.open = 'build';
    p.button.fire('mouseover');
    assert.equal(p.board.classList.contains('focus'), false, 'while a list is open the page lights the cards on render');
  });
});
