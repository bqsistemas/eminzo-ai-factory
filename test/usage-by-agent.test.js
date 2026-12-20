// usage_by_agent: tokens and tool calls per role and per round, next to cost_by_agent.
// Same attribution as the cost (jobCostBreakdown / codexJobCost), same shape and key order:
//   { by_role: { <role>: leaf }, by_round: { "<n>": leaf, unassigned: leaf } }
//   leaf = { input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, tool_calls }
// Codex leaves carry null for what Codex does not report, never 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { codexAccounting, codexJobCost, codexJobUsage, jobCostBreakdown, jobUsageBreakdown } from '../factory/lib/cost.js';
import { tempDir } from './helpers/tmp.js';
import { homeConfigEnv, writeHomeConfig } from './helpers/temp-home.js';

const PRICES = { opus: { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 } };
const ID = '009-usage';
const line = (o) => JSON.stringify(o);
const user = (content) => line({ type: 'user', message: { role: 'user', content } });
const jsonl = (...rows) => `${rows.join('\n')}\n`;
const folder = `Job folder: factory/jobs/${ID}/`;
// One assistant message is written once per content block, repeating its id and usage.
const block = (id, model, usage, ...tools) => line({ type: 'assistant', message: {
  id, model, role: 'assistant', usage,
  content: tools.map((toolId) => ({ type: 'tool_use', id: toolId, name: 'Bash', input: {} })),
} });
const U = (input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens) => (
  { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens });

const BUILDER = {
  agentType: 'builder',
  text: jsonl(
    user(`${folder}\nRound folder: factory/jobs/${ID}/round-1/\nBranch: factory/${ID}`),
    block('b1', 'claude-opus-4-5', U(10, 1000, 200, 30), 't1'),
    block('b1', 'claude-opus-4-5', U(10, 1000, 200, 30), 't2'),
    block('b1', 'claude-opus-4-5', U(10, 1000, 200, 30), 't2'), // the same block written again
    user(`Round 1 needs changes. Read factory/jobs/${ID}/round-1/.`),
    block('b2', 'claude-opus-4-5', U(5, 400, 100, 0)),
  ),
};
const INTAKE = { agentType: 'intake', text: jsonl(user(folder), block('i1', 'claude-opus-4-5', U(1, 2, 3, 4), 'x1', 'x2', 'x3')) };
const OTHER = { agentType: 'builder', text: jsonl(user('Job folder: factory/jobs/010-other/'), block('o1', 'claude-opus-4-5', U(9, 9, 9, 9), 'z')) };
const leaf = (input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, tool_calls) => (
  { input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, tool_calls });

test('Claude usage counts tokens once per message and tool_use blocks once per block id', () => {
  const usage = jobUsageBreakdown([BUILDER, INTAKE, OTHER], ID, PRICES);
  assert.deepEqual(Object.keys(usage), ['by_role', 'by_round']);
  assert.deepEqual(Object.keys(usage.by_role), ['builder', 'intake']);
  assert.deepEqual(usage.by_role.builder, leaf(15, 1400, 300, 30, 2));
  assert.deepEqual(usage.by_role.intake, leaf(1, 2, 3, 4, 3));
  assert.deepEqual(Object.keys(usage.by_round), ['1', '2', 'unassigned']);
  assert.deepEqual(usage.by_round['1'], leaf(10, 1000, 200, 30, 2));
  assert.deepEqual(usage.by_round['2'], leaf(5, 400, 100, 0, 0));
  assert.deepEqual(usage.by_round.unassigned, leaf(1, 2, 3, 4, 3));
});

test('Claude usage uses the same roles and rounds as cost_by_agent', () => {
  const cost = jobCostBreakdown([BUILDER, INTAKE, OTHER], ID, PRICES);
  const usage = jobUsageBreakdown([BUILDER, INTAKE, OTHER], ID, PRICES);
  assert.deepEqual(Object.keys(usage.by_role), Object.keys(cost.by_role));
  assert.deepEqual(Object.keys(usage.by_round), Object.keys(cost.by_round));
});

test('Claude usage is deterministic across transcript order', () => {
  const a = jobUsageBreakdown([BUILDER, INTAKE], ID, PRICES);
  const b = jobUsageBreakdown([INTAKE, BUILDER], ID, PRICES);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('without transcripts the Claude usage is empty, not zero-filled', () => {
  assert.deepEqual(jobUsageBreakdown([], ID, PRICES), { by_role: {}, by_round: {} });
  assert.deepEqual(jobUsageBreakdown([OTHER], ID, PRICES), { by_role: {}, by_round: {} });
});

test('a message of a model with no price is left out, as it is for the cost', () => {
  const unpriced = { agentType: 'builder', text: jsonl(user(folder), block('u1', 'claude-mystery-9', U(1, 1, 1, 1), 'q')) };
  assert.deepEqual(jobUsageBreakdown([unpriced], ID, PRICES), { by_role: {}, by_round: {} });
});

test('a transcript with malformed lines and missing usage fields still counts what it can', () => {
  const rough = { agentType: 'builder', text: `${user(folder)}\nnot json\n${block('m1', 'claude-opus-4-5', { output_tokens: 7 }, 'k')}\n` };
  assert.deepEqual(jobUsageBreakdown([rough], ID, PRICES).by_role.builder, leaf(0, 7, 0, 0, 1));
});

// ---- Codex --------------------------------------------------------------------------
const root = '/repo';
const cjob = { id: ID, provider: 'codex', worktree: `${root}/.worktrees/${ID}` };
const CPRICES = { model: { input: 10, cache_read: 2, cache_write: 5, output: 20 } };
const ev = (type, payload) => ({ type, payload });
const ctx = () => ev('turn_context', { cwd: cjob.worktree, model: 'model' });
const prompt = (text) => ev('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const snap = (input, output, cached) => ev('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: input, output_tokens: output, ...(cached ? { cached_input_tokens: cached } : {}) } } });
const session = (id, rows) => [ev('session_meta', { id, cwd: cjob.worktree }), ...rows].map(line).join('\n');
const contract = (round, role) => `Job folder: factory/jobs/${ID}/\n${round ? `Round folder: factory/jobs/${ID}/round-${round}/\n` : ''}Branch: factory/${ID}\n\nRead factory/project.md, factory/roles/${role}.md and write the file.`;
const BUILD = session('s-build', [
  prompt(contract(1, 'builder')), ctx(), snap(1000, 100, 400),
  prompt(contract(2, 'builder')), ctx(), snap(1500, 150, 400),
]);
const SPEC = session('s-spec', [prompt(contract(0, 'spec-writer')), ctx(), snap(100, 10)]);

test('Codex usage reports ordinary input, cached input, output, and null for what it does not report', () => {
  const usage = codexJobUsage([BUILD, SPEC], cjob, CPRICES, root);
  assert.deepEqual(Object.keys(usage), ['by_role', 'by_round']);
  assert.deepEqual(Object.keys(usage.by_role), ['builder', 'spec-writer']);
  // Codex input includes cached tokens: round 1 is 600 ordinary + 400 cached; round 2 adds 500 ordinary.
  assert.deepEqual(usage.by_role.builder, leaf(1100, 150, 400, null, null));
  assert.deepEqual(usage.by_role['spec-writer'], leaf(100, 10, 0, null, null));
  assert.deepEqual(Object.keys(usage.by_round), ['1', '2', 'unassigned']);
  assert.deepEqual(usage.by_round['1'], leaf(600, 100, 400, null, null));
  assert.deepEqual(usage.by_round['2'], leaf(500, 50, 0, null, null));
});

test('Codex usage follows the cost: unavailable cost means no usage, and cost itself is unchanged', () => {
  assert.equal(codexJobUsage([], cjob, CPRICES, root), null);
  assert.equal(codexJobUsage([BUILD], cjob, {}, root), null); // missing price -> cost unavailable
  const cost = codexJobCost([BUILD, SPEC], cjob, CPRICES, root);
  assert.deepEqual(Object.keys(cost).sort(), ['cost_by_agent', 'cost_reason', 'cost_status', 'cost_usd']);
});

test('codexAccounting returns exactly what the two single-purpose functions return', () => {
  const both = codexAccounting([BUILD, SPEC], cjob, CPRICES, root);
  assert.deepEqual(both.cost, codexJobCost([BUILD, SPEC], cjob, CPRICES, root));
  assert.deepEqual(both.usage, codexJobUsage([BUILD, SPEC], cjob, CPRICES, root));
  assert.deepEqual(codexAccounting([], cjob, CPRICES, root).usage, null);
});

// ---- job sync -----------------------------------------------------------------------
// `prices` is the general config (~/.eminzo/config.json): `{ prices }` for Claude, `{ codex_prices }` for Codex.
function syncFixture(job, prices) {
  const home = homeConfigEnv(prices);
  const base = tempDir('usage-sync-');
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const jobFile = join(base, 'factory/jobs', job.id, 'job.json');
  put(jobFile, JSON.stringify({ stage: 'build', round: 1, reviews: {}, ...job, worktree: join(base, '.worktrees', job.id) }));
  put(join(base, 'factory/config.json'), '{}'); // a repository config carries no prices
  const run = (env) => spawnSync(fileURLToPath(new URL('../factory/bin/job', import.meta.url)), [job.id, 'sync'], {
    encoding: 'utf8', env: { ...process.env, ...home, FACTORY_ROOT: base, ...env },
  });
  return { base, home, put, run, read: () => JSON.parse(readFileSync(jobFile, 'utf8')) };
}

test('job sync writes usage_by_agent next to cost_by_agent for Claude, and keeps cost_by_agent identical', () => {
  const fx = syncFixture({ id: ID, provider: 'claude', title: 'T', issue: 9 }, { prices: PRICES });
  const sub = join(fx.base, 'transcripts/session/subagents');
  fx.put(join(sub, 'agent-1.jsonl'), BUILDER.text);
  fx.put(join(sub, 'agent-1.meta.json'), JSON.stringify({ agentType: 'builder' }));
  const res = fx.run({ FACTORY_TRANSCRIPTS: join(fx.base, 'transcripts') });
  assert.equal(res.status, 0, res.stderr);
  const job = fx.read();
  const { cost_usd, ...expected } = jobCostBreakdown([BUILDER], ID, PRICES);
  assert.equal(job.cost_usd, cost_usd);
  assert.deepEqual(job.cost_by_agent, expected);
  assert.deepEqual(job.usage_by_agent.by_role.builder, leaf(15, 1400, 300, 30, 2));
});

test('job sync keeps the known cost and usage when the transcripts are pruned, and drops usage when Codex cost turns unavailable', () => {
  const fx = syncFixture({ id: ID, provider: 'claude', issue: 9 }, { prices: PRICES });
  const sub = join(fx.base, 'transcripts/session/subagents');
  fx.put(join(sub, 'agent-1.jsonl'), BUILDER.text);
  fx.put(join(sub, 'agent-1.meta.json'), JSON.stringify({ agentType: 'builder' }));
  assert.equal(fx.run({ FACTORY_TRANSCRIPTS: join(fx.base, 'transcripts') }).status, 0);
  const first = fx.read();
  assert.equal(fx.run({ FACTORY_TRANSCRIPTS: join(fx.base, 'empty') }).status, 0);
  const pruned = fx.read();
  assert.deepEqual(pruned.usage_by_agent, first.usage_by_agent);
  assert.deepEqual(pruned.cost_by_agent, first.cost_by_agent);

  const cx = syncFixture({ id: ID, provider: 'codex' }, { codex_prices: CPRICES });
  const sessions = join(cx.base, 'sessions');
  const wt = join(cx.base, '.worktrees', ID);
  cx.put(join(sessions, 'rollout.jsonl'), session('s-build', [prompt(contract(1, 'builder')), ev('turn_context', { cwd: wt, model: 'model' }), snap(1000, 100)])
    .replace(`"cwd":"${cjob.worktree}"`, `"cwd":"${wt}"`));
  assert.equal(cx.run({ FACTORY_CODEX_SESSIONS: sessions }).status, 0);
  assert.deepEqual(cx.read().usage_by_agent.by_role.builder, leaf(1000, 100, 0, null, null));
  writeHomeConfig(cx.home, {});
  assert.equal(cx.run({ FACTORY_CODEX_SESSIONS: sessions }).status, 0);
  assert.equal(Object.hasOwn(cx.read(), 'usage_by_agent'), false);
});
