// Every agent avatar of the board names its agent (`data-agent`), so a page that skins the dashboard (the desktop app draws its crew)
// can draw that agent's own look; the engine itself keeps its coloured squares. And the list a station opens stays inside the board.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { placeStationList, stationHtml, stationListHtml, stationMiniHtml, stationsOf } from '../factory/stations.js';
import { cornerAvatarsHtml } from '../factory/job-card.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const i18n = JSON.parse(dashboardSource().match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const NOW = Date.parse('2026-11-30T12:00:00Z');
const job = (id, stage, extra = {}) => ({ id, issue: Number.parseInt(id, 10), title: `Title ${id}`, stage, round: 1, max_rounds: 3, updated: '2026-11-30T11:58:00Z', ...extra });
const agentsIn = (html) => [...html.matchAll(/data-agent="([^"]+)"/g)].map((m) => m[1]);

describe('the agent of every avatar', () => {
  test('a station of one agent marks its avatars with that agent, lit or free', () => {
    const st = stationsOf([job('1-a', 'build'), job('2-b', 'build')]);
    assert.deepEqual(agentsIn(stationHtml(st.build, T)), ['builder', 'builder']);
    assert.deepEqual(agentsIn(stationHtml(stationsOf([]).intake, T)), ['intake']);
    assert.deepEqual(agentsIn(stationMiniHtml(stationsOf([]).spec, T)), ['spec-writer']);
    assert.deepEqual(agentsIn(stationMiniHtml(stationsOf([]).approve, T)), ['approver']);
  });

  test('the thin Review lane shows the lens that works, else the code lens', () => {
    assert.deepEqual(agentsIn(stationMiniHtml(stationsOf([]).review, T)), ['review-code']);
    const st = stationsOf([job('3-c', 'review', { reviews: { code: 'PASS', ui: 'pending' } })]);
    assert.deepEqual(agentsIn(stationMiniHtml(st.review, T)), ['review-ui']);
    assert.match(stationMiniHtml(st.review, T), /class="av on" style="--c: #14b8a6"/);
  });

  test('the rows of a list name their agent, and a free lens row names its lens', () => {
    const st = stationsOf([job('3-c', 'review', { reviews: { code: 'PASS', ui: 'pending' } })]);
    assert.deepEqual(agentsIn(stationListHtml(st.review, T, { now: NOW })), ['review-code', 'review-ui', 'review-security', 'review-ux']);
    assert.deepEqual(agentsIn(stationListHtml(stationsOf([job('1-a', 'build')]).build, T, { now: NOW })), ['builder']);
  });

  test('the machine and the people have no agent', () => {
    const st = stationsOf([job('4-d', 'gate'), job('5-e', 'merging'), job('6-f', 'needs-human')]);
    for (const stage of ['gate', 'merging', 'needs-human', 'needs-info']) {
      assert.deepEqual(agentsIn(stationHtml(st[stage], T) + stationMiniHtml(st[stage], T) + stationListHtml(st[stage], T, { now: NOW })), [], stage);
    }
  });

  test('the corner avatars of a card name their agents; the checks avatar names none', () => {
    assert.deepEqual(agentsIn(cornerAvatarsHtml({ stage: 'build' }, T)), ['builder']);
    assert.deepEqual(agentsIn(cornerAvatarsHtml({ stage: 'review', reviews: { code: 'pending', ux: 'pending' } }, T)).sort(), ['review-code', 'review-ux']);
    assert.deepEqual(agentsIn(cornerAvatarsHtml({ stage: 'gate' }, T, { checking: true })), []);
  });
});

// A stub board and list: the list's box depends on the side it opens to (`flip` opens it to the left of its lane).
function stubs({ board = { left: 0, right: 1000 }, right, left }) {
  const classes = new Set();
  const style = { translate: '' };
  const pop = {
    style,
    classList: {
      contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => { if (on) classes.add(c); else classes.delete(c); return on; },
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
    },
    getBoundingClientRect: () => (classes.has('flip') ? left : right),
  };
  return {
    pop,
    flipped: () => classes.has('flip'),
    board: { querySelector: (sel) => (sel === '.spop' ? pop : null), getBoundingClientRect: () => board },
  };
}

describe('the place of an open list', () => {
  test('a list that opens left off the board opens right instead (a thin lane near the left edge)', () => {
    const s = stubs({ left: { left: -80, right: 250 }, right: { left: 300, right: 630 } });
    s.pop.classList.add('flip');
    placeStationList(s.board);
    assert.equal(s.flipped(), false);
    assert.equal(s.pop.style.translate, '');
  });

  test('a list that opens right off the board opens left instead', () => {
    const s = stubs({ left: { left: 500, right: 830 }, right: { left: 850, right: 1180 } });
    placeStationList(s.board);
    assert.equal(s.flipped(), true);
    assert.equal(s.pop.style.translate, '');
  });

  test('a list that fits stays on its side', () => {
    const s = stubs({ left: { left: 100, right: 430 }, right: { left: 460, right: 790 } });
    s.pop.classList.add('flip');
    placeStationList(s.board);
    assert.equal(s.flipped(), true);
  });

  test('when no side fits (a narrow window), the list keeps the better side and shifts back inside the board', () => {
    const s = stubs({ board: { left: 0, right: 400 }, left: { left: -150, right: 180 }, right: { left: 220, right: 550 } });
    s.pop.classList.add('flip');
    placeStationList(s.board);
    assert.equal(s.flipped(), true);
    assert.equal(s.pop.style.translate, '158px 0');
  });

  test('a board with no open list is left alone', () => {
    assert.doesNotThrow(() => placeStationList({ querySelector: () => null }));
    assert.doesNotThrow(() => placeStationList(null));
  });

  test('the page places the list after every render and on resize', () => {
    const page = readFileSync(new URL('../factory/dashboard.js', import.meta.url), 'utf8');
    assert.match(page, /if \(openStation\) placeStationList\(\$board\);/);
    assert.match(page, /addEventListener\('resize', \(\) => placeStationList\(\$\('board'\)\)\)/);
  });
});
