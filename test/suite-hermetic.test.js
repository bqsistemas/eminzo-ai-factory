// The suite must not depend on the base branch of the real factory/config.json: every fixture that copies
// that config into a fake repository (which only creates and publishes `main`) pins `base` to origin/main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseFixture } from './helpers/base-harness.js';
import { gateFixture } from './helpers/gate-fixture.js';
import { setup as checkReuse } from './helpers/check-reuse-harness.js';
import { setup as configLocal } from './helpers/config-local-harness.js';
import { setup as job } from './helpers/job-harness.js';
import { setup as jobMerge } from './helpers/job-merge-harness.js';
import { setup as jobPrMerged } from './helpers/job-pr-merged-harness.js';
import { setup as jobPrRejection } from './helpers/job-pr-rejection-harness.js';
import { setup as laneXs } from './helpers/lane-xs-harness.js';
import { setup as reposJob } from './helpers/repos-job.js';

const baseOf = (root) => JSON.parse(readFileSync(join(root, 'factory/config.json'), 'utf8')).base;

const fixtures = {
  'base-harness': () => baseFixture().root,
  'gate-fixture': () => gateFixture().root,
  'check-reuse-harness': () => checkReuse().root,
  'config-local-harness': () => configLocal().root,
  'job-harness': () => job().root,
  'job-merge-harness': () => jobMerge().root,
  'job-pr-merged-harness': () => jobPrMerged().root,
  'job-pr-rejection-harness': () => jobPrRejection().root,
  'lane-xs-harness': () => laneXs().root,
  'repos-job': () => reposJob().root,
};

for (const [name, build] of Object.entries(fixtures)) {
  test(`AC-3: ${name} pins base to origin/main whatever the real config says`, () => {
    assert.equal(baseOf(build()), 'origin/main');
  });
}
