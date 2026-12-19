// Guard: an engine command run through a shared harness or fixture never reads this machine's HOME. The engine reads
// ~/.eminzo/config.json (code_index, memory switches); a harness that inherits the real HOME lets that file change a test's result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { setup as job } from './helpers/job-harness.js';
import { setup as jobMerge } from './helpers/job-merge-harness.js';
import { setup as jobPrMerged } from './helpers/job-pr-merged-harness.js';
import { setup as jobPrRejection } from './helpers/job-pr-rejection-harness.js';
import { setup as laneXs } from './helpers/lane-xs-harness.js';
import { setup as configLocal } from './helpers/config-local-harness.js';
import { setup as checkReuse } from './helpers/check-reuse-harness.js';
import { setup as repos } from './helpers/repos-job.js';
import { baseFixture } from './helpers/base-harness.js';
import { gateFixture } from './helpers/gate-fixture.js';
import { fixture as approve } from './helpers/approve-fixture.js';
import { makeWorld } from './helpers/learnings-fixture.js';
import { tempHomeEnv } from './helpers/temp-home.js';
import { tempDir } from './helpers/tmp.js';

const root = new URL('..', import.meta.url).pathname;
const HARNESSES = {
  'job-harness': () => job().env,
  'job-merge-harness': () => jobMerge().env,
  'job-pr-merged-harness': () => jobPrMerged().env,
  'job-pr-rejection-harness': () => jobPrRejection().env,
  'lane-xs-harness': () => laneXs().env,
  'config-local-harness': () => configLocal().env,
  'check-reuse-harness': () => checkReuse().env,
  'repos-job': () => repos().env,
  'base-harness': () => baseFixture().env,
  'gate-fixture': () => gateFixture().env,
  'approve-fixture': () => approve().env,
  'learnings-fixture': () => makeWorld().clone('probe').env,
};

// What the engine itself does: read the capability switches of the HOME in its environment.
const PROBE = `import(${JSON.stringify(`${root}factory/lib/capabilities.js`)}).then((m) => console.log(JSON.stringify(m.readCapabilities({ env: process.env }))));`;

for (const [name, make] of Object.entries(HARNESSES)) {
  test(`${name}: the engine reads a temp HOME, never this machine's`, () => {
    const env = make();
    assert.ok(env.HOME && env.HOME !== homedir(), 'HOME is not the real one');
    assert.equal(env.USERPROFILE, env.HOME);
    // A sentinel in the temp HOME is what the engine sees...
    mkdirSync(join(env.HOME, '.eminzo'), { recursive: true });
    writeFileSync(join(env.HOME, '.eminzo/config.json'), JSON.stringify({ code_index: { enabled: true } }));
    const res = spawnSync(process.execPath, ['-e', PROBE], { env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /"code_index"[^}]*true/, 'the sentinel config of the temp HOME was read');
  });
}

test('tempHomeEnv gives HOME and USERPROFILE one empty folder under the test folder', () => {
  const dir = tempDir('eminzo-home-guard-');
  const e = tempHomeEnv(dir);
  assert.equal(e.HOME, e.USERPROFILE);
  assert.ok(e.HOME.startsWith(dir));
});

// A new harness or fixture that spawns the engine must take its HOME from temp-home.js, or it silently skips the isolation above.
const OWN_HOME = {
  'status-fixture.js': 'sets HOME to its own temp dir',
  'red-base-harness.js': 'only reuses the env (t.env) of job-harness.js',
  'repos-merge.js': 'only reuses the env of repos-job.js',
};
test('every harness or fixture that spawns the engine imports a temp HOME from temp-home.js', () => {
  const dir = new URL('./helpers/', import.meta.url);
  const files = readdirSync(dir).filter((f) => /harness.*\.js$|fixture.*\.js$/.test(f) || f === 'repos-job.js');
  assert.ok(files.length >= 12, 'the scan found the harnesses');
  const bad = files.filter((f) => {
    const text = readFileSync(new URL(f, dir), 'utf8');
    const spawns = /factory\/bin|spawnSync|execFile/.test(text);
    const isolated = /import \{[^}]*\b(tempHomeEnv|isolatedHomeEnv)\b[^}]*\} from '\.\/temp-home\.js'/.test(text);
    return spawns && !isolated && !(f in OWN_HOME);
  });
  assert.deepEqual(bad, [], 'these helpers spawn the engine without a temp HOME');
});
