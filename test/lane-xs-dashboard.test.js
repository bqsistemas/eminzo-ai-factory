// Plan P0-6, dashboard: the XS chip on the card and the stages an XS job skips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { derivePipeline, laneChip, laneChipHtml, stageDetails } from '../factory/job-files.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();
const states = (job) => Object.fromEntries(derivePipeline(job).map((s) => [s.key, s.state]));

test('an xs job shows spec and approve as skipped, never pending', () => {
  assert.deepEqual(states({ lane: 'xs', stage: 'build' }), {
    intake: 'complete', spec: 'skipped', build: 'active', gate: 'pending', review: 'pending', approve: 'skipped', merge: 'pending',
  });
  assert.deepEqual(states({ lane: 'xs', stage: 'review' }), {
    intake: 'complete', spec: 'skipped', build: 'complete', gate: 'complete', review: 'active', approve: 'skipped', merge: 'pending',
  });
  assert.equal(states({ lane: 'xs', stage: 'approve' }).approve, 'skipped');
  assert.deepEqual(states({ lane: 'xs', stage: 'merged' }), {
    intake: 'complete', spec: 'skipped', build: 'complete', gate: 'complete', review: 'complete', approve: 'skipped', merge: 'complete',
  });
});

test('a normal job, and a promoted job, skip nothing', () => {
  assert.ok(!Object.values(states({ lane: 'normal', stage: 'build' })).includes('skipped'));
  assert.ok(!Object.values(states({ stage: 'merged' })).includes('skipped'));
  assert.ok(!Object.values(states({ lane: 'normal', promoted_from: 'xs', stage: 'spec' })).includes('skipped'));
});

test('skipped stages count as passed over and say Skipped', () => {
  assert.equal(stageDetails({ lane: 'xs', stage: 'merged' }, 'spec').status, 'Skipped');
  assert.equal(stageDetails({ lane: 'xs', stage: 'merged' }, 'merge').progress, '7/7 stages');
});

test('the chip says XS, or XS→normal after a promotion, and nothing for normal jobs', () => {
  assert.equal(laneChip({ lane: 'xs' }), 'XS');
  assert.equal(laneChip({ lane: 'normal', promoted_from: 'xs' }), 'XS→normal');
  assert.equal(laneChip({ lane: 'normal' }), null);
  assert.equal(laneChip({}), null);
  assert.equal(laneChip(null), null);
  assert.equal(laneChipHtml({ lane: 'xs' }), '<span class="lane-chip" data-visual-check>XS</span>');
  assert.equal(laneChipHtml({ lane: 'normal', promoted_from: 'xs' }), '<span class="lane-chip" data-visual-check>XS→normal</span>');
  assert.equal(laneChipHtml({ lane: 'normal' }), '');
});

test('the dashboard styles the lane chip and puts it on the card', () => {
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.match(css, /\.lane-chip\s*\{/);
  assert.match(readFileSync(new URL('../factory/job-card.js', import.meta.url), 'utf8'), /laneChipHtml\(job\)/);
});
