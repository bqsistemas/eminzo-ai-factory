// Worker-first metrics: execution time per stage (stage_log windows, active time from transcripts), continuity
// (recreations and reasons from attempt and worker_sessions), and `job <id> sync` / `job metrics` carrying them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { jobProfile } from '../factory/lib/profile.js';
import { continuityOf } from '../factory/lib/worker-session.js';
import { computeMetrics, metricsText } from '../factory/lib/metrics.js';
import { publicJob } from '../factory/lib/product-view.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const ID = '021-worker-metrics';
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const LOG = [
  { stage: 'intake', round: 0, at: at(0) }, { stage: 'spec', round: 0, at: at(10) }, { stage: 'build', round: 1, at: at(20) },
  { stage: 'gate', round: 1, at: at(40) }, { stage: 'build', round: 2, at: at(50) }, { stage: 'review', round: 2, at: at(70) },
];
const entry = (min, extra = {}) => JSON.stringify({ timestamp: at(min), ...extra });
const WORKER = { agentType: 'eminzo-worker', text: [
  entry(0, { type: 'user', message: { content: `Job folder: factory/jobs/${ID}/` } }),
  entry(2, { type: 'assistant', message: { content: [] } }), entry(6, { type: 'assistant', message: { content: [] } }),
  entry(25, { type: 'assistant', message: { content: [] } }), entry(30, { type: 'assistant', message: { content: [] } }),
].join('\n') };

test('time per stage and round: wall time from the stage_log windows, active time from the worker transcript', () => {
  const p = jobProfile([WORKER], ID, undefined, LOG, Date.parse(at(80)));
  assert.deepEqual(p.time_by_stage, [
    { stage: 'intake', round: 0, wall_minutes: 10, active_minutes: 6 },
    { stage: 'spec', round: 0, wall_minutes: 10, active_minutes: 0 },
    { stage: 'build', round: 1, wall_minutes: 20, active_minutes: 5 },
    { stage: 'gate', round: 1, wall_minutes: 10, active_minutes: null },
    { stage: 'build', round: 2, wall_minutes: 20, active_minutes: 0 },
    { stage: 'review', round: 2, wall_minutes: 10, active_minutes: null },
  ]);
});

test('the open last window has no wall time until the job is over; no stage_log or no transcript leaves the existing keys alone', () => {
  const open = jobProfile([WORKER], ID, undefined, LOG.slice(0, 5));
  assert.deepEqual(open.time_by_stage.at(-1), { stage: 'build', round: 2, wall_minutes: null, active_minutes: 0 });
  const plain = jobProfile([WORKER], ID);
  assert.equal(plain.time_by_stage, undefined);
  assert.deepEqual(Object.keys(plain).sort(), ['background_commands', 'builder_minutes', 'commands_by_kind', 'time_by_kind', 'transcripts', 'untimed_commands']);
  const none = jobProfile([], ID, undefined, LOG, Date.parse(at(80)));
  assert.equal(none.time_by_stage[0].active_minutes, null, 'without a worker transcript the active time is unknown, not 0');
  assert.equal(none.time_by_stage[0].wall_minutes, 10);
});

test('continuity: recreations are the attempts after the first, with the reasons of the sessions kept', () => {
  const job = { attempt: { n: 4 }, worker_sessions: [
    { stage: 'intake', round: 0, model: 'm', provider: 'claude', reason: 'first', at: at(0) },
    { stage: 'build', round: 1, model: 'm', provider: 'claude', reason: 'lost-session', at: at(20) },
    { stage: 'build', round: 2, model: 'm2', provider: 'claude', reason: 'model-escalation', at: at(50) },
    { stage: 'build', round: 2, model: 'm2', provider: 'claude', reason: 'lost-session', at: at(55) },
  ] };
  const c = continuityOf(job);
  assert.equal(c.attempts, 4);
  assert.equal(c.recreations, 3);
  assert.deepEqual(c.reasons, { 'lost-session': 2, 'model-escalation': 1 });
  assert.deepEqual(c.sessions.map((s) => s.model), ['m', 'm', 'm2', 'm2'], 'each record keeps the model it ran with');
  assert.equal(continuityOf({ attempt: { n: 0 } }).recreations, 0);
  assert.equal(continuityOf({}), null);
  assert.equal(continuityOf({ worker_sessions: job.worker_sessions }).recreations, 3, 'a job from before attempts counts its sessions');
});

function metricsRoot(jobs) {
  const root = tempDir('factory-worker-metrics-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main' }));
  for (const [id, extra] of Object.entries(jobs)) {
    mkdirSync(join(root, 'factory/jobs', id), { recursive: true });
    writeFileSync(join(root, 'factory/jobs', id, 'job.json'), JSON.stringify({ id, round: 1, stage: 'merged', ...extra }));
  }
  return root;
}
const S = (reason) => ({ stage: 'build', round: 1, model: 'm', provider: 'claude', reason, at: at(0) });

test('job metrics counts worker recreations and their reasons across jobs; jobs from before the worker do not count', () => {
  const root = metricsRoot({
    '001-a': { attempt: { n: 3 }, worker_sessions: [S('first'), S('lost-session'), S('recovery')] },
    '002-b': { attempt: { n: 1 }, worker_sessions: [S('first')] },
    '003-c': {},
  });
  const m = computeMetrics(root, 20);
  assert.deepEqual(m.worker_continuity, { jobs: 2, recreations: 2, by_reason: { 'lost-session': 1, recovery: 1 } });
  assert.match(metricsText(m), /worker recreations: 2 in 2 jobs \(lost-session 1, recovery 1\)/);
  assert.equal(computeMetrics(metricsRoot({ '003-c': {} }), 20).worker_continuity.jobs, 0);
  assert.doesNotMatch(metricsText(computeMetrics(metricsRoot({ '003-c': {} }), 20)), /worker recreations/);
});

test('job <id> sync stores the worker by stage and the time by stage; profile prints them with the continuity', (t) => {
  const root = metricsRoot({});
  const dir = join(root, 'factory/jobs', ID);
  const transcripts = tempDir('factory-worker-transcripts-');
  t.after(() => rmSync(transcripts, { recursive: true, force: true }));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', prices: { sonnet: { input: 3, output: 15, cache_write: 3.75, cache_read: 0.3 } } }));
  writeFileSync(join(dir, 'job.json'), JSON.stringify({
    id: ID, issue: 21, title: 't', provider: 'claude', stage: 'merged', round: 2, reviews: {}, history: [], cost_usd: null, cost_status: 'pending',
    started: at(0), finished: at(80), stage_log: LOG, attempt: { n: 2 }, worker_sessions: [S('first'), S('lost-session')],
  }));
  const sub = join(transcripts, 'session-1/subagents');
  mkdirSync(sub, { recursive: true });
  const say = (id, min, output) => entry(min, { type: 'assistant', message: { id, model: 'claude-sonnet-4-5', content: [], usage: { input_tokens: 0, output_tokens: output } } });
  writeFileSync(join(sub, 'agent-w.jsonl'), [WORKER.text, say('x', 3, 1000), say('y', 26, 2000), say('z', 90, 500)].join('\n'));
  writeFileSync(join(sub, 'agent-w.meta.json'), JSON.stringify({ agentType: 'eminzo-worker' }));
  const env = { ...process.env, FACTORY_ROOT: root, FACTORY_TRANSCRIPTS: transcripts };
  const run = (...args) => spawnSync(join(repo, 'factory/bin/job'), [ID, ...args], { encoding: 'utf8', env });
  const sync = run('sync');
  assert.equal(sync.status, 0, sync.stderr);
  const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
  assert.deepEqual(job.cost_by_agent.by_stage.map((e) => `${e.stage}/${e.round}`), ['intake/0', 'build/1']);
  assert.equal(job.cost_by_agent.unattributed.tokens.output, 500);
  assert.equal(job.time_by_stage.find((e) => e.stage === 'build' && e.round === 1).wall_minutes, 20);
  const profile = run('profile');
  assert.equal(profile.status, 0, profile.stderr);
  assert.match(profile.stdout, /stage build r1: 20\.0 min wall/);
  assert.match(profile.stdout, /worker: 1 recreation \(lost-session 1\)/);
});

test('worker_continuity: recreations come from the attempt counter, by_reason only from the last 20 sessions', () => {
  const sessions = Array.from({ length: 20 }, (_, i) => S(i === 0 ? 'first' : 'lost-session'));
  const root = metricsRoot({ '001-a': { attempt: { n: 25 }, worker_sessions: sessions } });
  assert.deepEqual(computeMetrics(root, 20).worker_continuity, { jobs: 1, recreations: 24, by_reason: { 'lost-session': 19 } });
});

test('job <id> sync keeps wall time per stage with no transcript, for Claude and for Codex, and keeps tokens when nothing is priced', (t) => {
  for (const provider of ['claude', 'codex']) {
    const root = metricsRoot({});
    const dir = join(root, 'factory/jobs', ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'job.json'), JSON.stringify({
      id: ID, issue: 21, title: 't', provider, stage: 'merged', round: 2, reviews: {}, history: [], cost_usd: null,
      started: at(0), finished: at(80), stage_log: LOG, worktree: join(root, '.worktrees', ID),
    }));
    const empty = tempDir('factory-worker-empty-');
    t.after(() => rmSync(empty, { recursive: true, force: true }));
    const env = { ...process.env, FACTORY_ROOT: root, FACTORY_TRANSCRIPTS: empty, FACTORY_CODEX_SESSIONS: empty };
    assert.equal(spawnSync(join(repo, 'factory/bin/job'), [ID, 'sync'], { encoding: 'utf8', env }).status, 0, provider);
    const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
    assert.deepEqual(job.time_by_stage[0], { stage: 'intake', round: 0, wall_minutes: 10, active_minutes: null }, provider);
  }
  const root = metricsRoot({});
  const dir = join(root, 'factory/jobs', ID);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'job.json'), JSON.stringify({ id: ID, issue: 21, title: 't', provider: 'claude', stage: 'build', round: 1, reviews: {}, history: [], cost_usd: null, started: at(0), stage_log: LOG.slice(0, 3) }));
  const transcripts = tempDir('factory-worker-unpriced-');
  t.after(() => rmSync(transcripts, { recursive: true, force: true }));
  mkdirSync(join(transcripts, 's/subagents'), { recursive: true });
  const say = entry(3, { type: 'assistant', message: { id: 'x', model: 'mystery', content: [], usage: { input_tokens: 0, output_tokens: 700 } } });
  writeFileSync(join(transcripts, 's/subagents/agent-w.jsonl'), `${WORKER.text}\n${say}`);
  writeFileSync(join(transcripts, 's/subagents/agent-w.meta.json'), JSON.stringify({ agentType: 'eminzo-worker' }));
  const env = { ...process.env, FACTORY_ROOT: root, FACTORY_TRANSCRIPTS: transcripts };
  assert.equal(spawnSync(join(repo, 'factory/bin/job'), [ID, 'sync'], { encoding: 'utf8', env }).status, 0);
  const job = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
  assert.equal(job.cost_by_agent.by_stage[0].tokens.output, 700);
  assert.equal(job.cost_by_agent.by_stage[0].cost, null);
});

test('publicJob carries time_by_stage and does not silently cut by_stage at 50 entries', () => {
  const tokens = { input: 1, output: 1, cache_read: 0, cache_write: 0 };
  const by_stage = Array.from({ length: 120 }, (_, i) => ({ stage: 'build', round: (i % 3) + 1, tokens, cost: 0.01, model: `m${i}`, runtime: 'claude', worker: `w${i}`, sessions: [`s${i}`] }));
  const job = { id: ID, time_by_stage: [{ stage: 'intake', round: 0, wall_minutes: 1, active_minutes: null }], cost_by_agent: { by_role: { worker: 1 }, by_round: {}, by_stage, unattributed: { tokens, cost: 0 } } };
  const pub = publicJob(job);
  assert.deepEqual(pub.time_by_stage, job.time_by_stage);
  assert.equal(pub.cost_by_agent.by_stage.length, 120);
  const huge = publicJob({ ...job, cost_by_agent: { ...job.cost_by_agent, by_stage: Array.from({ length: 700 }, () => by_stage[0]) } });
  assert.equal(huge.cost_by_agent.by_stage.length, 500);
  assert.equal(huge.cost_by_agent.by_stage_truncated, true);
});
