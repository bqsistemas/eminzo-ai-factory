// Claude <-> Codex parity net. Every orchestration rule and config key exists for both
// providers, so no improvement can quietly land for only one of them.
//
// RULE MARKER CONVENTION (read this before adding a rule to a skill)
//   Each orchestration rule that applies to both providers carries a stable marker,
//   one per rule, on its own line next to the rule text, in BOTH skills:
//     .claude/skills/eminzo-factory/SKILL.md   (Claude, /eminzo-factory)
//     .agents/skills/eminzo-factory/SKILL.md   (Codex, $eminzo-factory)
//   Marker syntax: <!-- rule: kebab-case-name -->   (for example <!-- rule: output-contract -->)
//   The test below fails when the two marker sets differ, so a rule written in one
//   skill and not the other is a bug. Later plan steps add their markers here too:
//   incremental-re-review, lane-xs, and so on. Rename a marker only
//   in both skills at once. The wording of the rule may differ per provider; the
//   marker may not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORKER_STAGES, acceptsFirstLine, stageContract } from '../factory/lib/stage-contracts.js';
import { readText, referenceFiles } from './helpers/skill-text.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readText(path);
const config = JSON.parse(read('factory/config.json'));
const claude = config.providers.claude;
const codex = config.providers.codex;
const sorted = (value) => Object.keys(value ?? {}).sort();

test('providers.claude and providers.codex declare the same models', () => {
  assert.deepEqual(sorted(claude.models), sorted(codex.models));
});

test('providers.claude and providers.codex route the same builder levels and reviewer lenses', () => {
  assert.deepEqual(sorted(claude.routing?.builder), sorted(codex.routing?.builder));
  assert.deepEqual(sorted(claude.routing?.reviewers), sorted(codex.routing?.reviewers));
  for (const lens of sorted(claude.routing?.reviewers)) {
    const [a, b] = [claude, codex].map((p) => p.routing.reviewers[lens]);
    assert.deepEqual(sorted(a), sorted(b), `reviewer ${lens} has different fields per provider`);
  }
});

test('providers.claude and providers.codex declare the same lanes, when lanes exist', () => {
  assert.deepEqual(sorted(claude.lanes), sorted(codex.lanes));
  for (const lane of sorted(claude.lanes)) {
    assert.deepEqual(sorted(claude.lanes[lane]), sorted(codex.lanes[lane]), `lane ${lane} differs per provider`);
  }
});

// Role bodies are neutral (factory/roles/); `.claude/agents/` holds thin wrappers with the frontmatter.
// The stage roles (intake, spec-writer, builder) have no agent: the worker receives them with `job <id> prompt --with-role`.
const STAGE_ROLES = ['builder', 'intake', 'spec-writer'];
const allRoles = readdirSync(join(repo, 'factory/roles')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
const roles = allRoles.filter((role) => !STAGE_ROLES.includes(role));

// The job worker owns one output per stage, not one file (test/worker-agent.test.js covers it), so the single-file tables below skip it.
const fileRoles = roles.filter((role) => role !== 'worker');

test('every role has one Claude wrapper and one Codex profile pointing at that same role body, and no profile is orphaned', () => {
  assert.ok(roles.length > 0);
  for (const role of STAGE_ROLES) assert.ok(allRoles.includes(role), `${role} stays as a role file for \`job <id> role\``);
  const profiles = readdirSync(join(repo, '.codex/agents')).filter((f) => f.endsWith('.toml')).sort();
  assert.deepEqual(profiles, roles.map((role) => `eminzo-${role}.toml`));
  for (const role of roles) {
    const profile = read(`.codex/agents/eminzo-${role}.toml`);
    assert.ok(profile.includes(`factory/roles/${role}.md`), `eminzo-${role}.toml must point to factory/roles/${role}.md`);
    assert.ok(read(`.claude/agents/eminzo-${role}.md`).includes(`factory/roles/${role}.md`), `the eminzo-${role} wrapper must point to factory/roles/${role}.md`);
  }
});

const markers = (path) => [...read(path).matchAll(/<!--\s*rule:\s*([a-z0-9-]+)\s*-->/g)].map((m) => m[1]);

test('both orchestrator skills carry the same set of rule markers', () => {
  const a = markers('.claude/skills/eminzo-factory/SKILL.md');
  const b = markers('.agents/skills/eminzo-factory/SKILL.md');
  assert.ok(a.length > 0, 'the Claude skill has no rule markers');
  assert.equal(new Set(a).size, a.length, 'duplicate marker in the Claude skill');
  assert.equal(new Set(b).size, b.length, 'duplicate marker in the Codex skill');
  assert.deepEqual([...new Set(a)].sort(), [...new Set(b)].sort());
});

// P0-2: the output contract. file = what the role owns; token = its first-line protocol.
const OUTPUT = {
  'review-code': { file: '{round}/review-code.md', token: /^VERDICT: (PASS|CHANGES)\b/, samples: ['VERDICT: PASS', 'VERDICT: CHANGES'] },
  'review-security': { file: '{round}/review-security.md', token: /^VERDICT: (PASS|CHANGES)\b/, samples: ['VERDICT: PASS', 'VERDICT: CHANGES'] },
  'review-ui': { file: '{round}/review-ui.md', token: /^VERDICT: (PASS|CHANGES)\b/, samples: ['VERDICT: PASS', 'VERDICT: CHANGES'] },
  'review-ux': { file: '{round}/review-ux.md', token: /^VERDICT: (PASS|CHANGES)\b/, samples: ['VERDICT: PASS', 'VERDICT: CHANGES'] },
  approver: { file: '{job}/decision.md', token: /^(APPROVE|ESCALATE)\b/, samples: ['APPROVE', 'ESCALATE'] },
};

const frontmatter = (text) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
// Hook commands are YAML scalars, single or double quoted; unwrap them to the shell line.
const stopCommands = (text) => [...frontmatter(text).matchAll(/command:\s*(.+)$/gm)]
  .map((m) => m[1].trim().replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1').replaceAll('\\"', '"'));

test('each orchestrator skill creates jobs with its own provider, never the configured default', () => {
  // A person's factory/config.local.json may set default_provider to the other provider; a job made from Claude Code must
  // still be a Claude job (and one made from Codex a Codex job), so every `job new <n>` names its provider explicitly.
  for (const [path, provider] of [['.claude/skills/eminzo-factory/SKILL.md', 'claude'], ['.agents/skills/eminzo-factory/SKILL.md', 'codex']]) {
    const calls = read(path).match(/factory\/bin\/job new <n>[^`]*/g) ?? [];
    assert.ok(calls.length > 0, `${path} never creates a job`);
    for (const call of calls) assert.match(call, new RegExp(`--provider ${provider}\\b`), `${path}: "${call}" does not name --provider ${provider}`);
  }
});

test('the output table covers exactly the roles that exist', () => {
  assert.deepEqual(Object.keys(OUTPUT).sort(), fileRoles);
});

test('every Claude role wires a Stop hook to ensure-output for the file it owns', () => {
  for (const role of fileRoles) {
    const text = read(`.claude/agents/eminzo-${role}.md`);
    const roleBody = read(`factory/roles/${role}.md`);
    const { file, token, samples } = OUTPUT[role];
    assert.match(frontmatter(text), /^hooks:\n {2}Stop:/m, `${role} has no Stop hook`);
    const hook = stopCommands(text).find((c) => c.includes('factory/bin/ensure-output'));
    assert.ok(hook, `${role} does not call factory/bin/ensure-output`);
    assert.ok(hook.includes(`'${file}'`), `${role} hook must check ${file}`);
    const pattern = /ensure-output '[^']+' '([^']+)'/.exec(hook)?.[1];
    assert.ok(pattern, `${role} hook has no first-line regex`);
    const regex = new RegExp(pattern);
    for (const sample of samples) assert.ok(regex.test(sample), `${role} hook rejects ${sample}`);
    assert.ok(!regex.test('# Notes'), `${role} hook accepts a non-token first line`);
    assert.ok(token.test(samples[0]));
    assert.ok(roleBody.includes(file.replace('{job}', '<job folder>').replace('{round}', '<round folder>')),
      `${role} body does not name ${file}`);
  }
});

test('hook regexes reject near-miss first lines', () => {
  const nearMiss = {
    approver: ['APPROVED', 'ESCALATED'],
  };
  for (const role of fileRoles) {
    const misses = nearMiss[role] ?? ['VERDICT: PASSED', 'VERDICT: CHANGESX', 'VERDICT:PASS', 'verdict: PASS'];
    const hook = stopCommands(read(`.claude/agents/eminzo-${role}.md`)).find((c) => c.includes('ensure-output'));
    const regex = new RegExp(/ensure-output '[^']+' '([^']+)'/.exec(hook)[1]);
    for (const miss of misses) assert.ok(!regex.test(miss), `${role} hook accepts ${miss}`);
  }
});

test('the worker has no nudge Stop hook, only ensure-output (per stage)', () => {
  const commands = stopCommands(read('.claude/agents/eminzo-worker.md'));
  assert.ok(!commands.some((c) => c.includes('factory/bin/nudge')));
  assert.ok(commands.some((c) => /factory\/bin\/ensure-output --stage/.test(c)));
});

test('the stage first lines the worker is held to accept their tokens and reject near misses', () => {
  const samples = {
    intake: [['ACCEPT', 'NEEDS-INFO', 'REJECT'], ['ACCEPTED', 'REJECTED', 'NEEDS-INFOS']],
    spec: [['# Spec: Dark mode'], ['# Spec:', '#Spec: x']],
    build: [['STATUS: READY', 'STATUS: BLOCKED'], ['STATUS: READYX', 'STATUS: BLOCKEDX', 'STATUS: DONE']],
  };
  for (const [stage, [good, bad]] of Object.entries(samples)) {
    for (const line of good) assert.ok(acceptsFirstLine(stage, line), `${stage} accepts ${line}`);
    for (const line of bad) assert.ok(!acceptsFirstLine(stage, line), `${stage} rejects ${line}`);
  }
});

test('every Claude wrapper has the Before you finish section (generated from the template)', () => {
  for (const role of roles) {
    const body = read(`.claude/agents/eminzo-${role}.md`);
    const section = /\*\*Before you finish\*\*([\s\S]*)$/.exec(body)?.[1];
    assert.ok(section, `${role} has no "Before you finish" section`);
    assert.match(section, /Write tool/, `${role}: step 1 must call the Write tool`);
    // The Stop hook (ensure-output) already checks the first line, so the Claude wrapper does not repeat it with head -1.
    assert.doesNotMatch(section, /head -1/, `${role}: the Stop hook checks the first line; no head -1 step`);
    assert.match(body, /Stop:[\s\S]*factory\/bin\/ensure-output/, `${role}: the Stop hook must check the output`);
    assert.match(section, /2\. Reply to the orchestrator with exactly one line/, `${role}: step 2 must reply with one line`);
  }
});

// What each Codex profile must show: the full path of its own file and its own tokens.
const TOKENS = { approver: ['APPROVE', 'ESCALATE'] };

test('every Codex profile names its own output file and tokens', () => {
  for (const role of fileRoles) {
    const profile = read(`.codex/agents/eminzo-${role}.toml`);
    const path = OUTPUT[role].file.replace('{job}', 'factory/jobs/<id>').replace('{round}', 'factory/jobs/<id>/round-N');
    assert.ok(profile.includes(`head -1 ${path}`), `eminzo-${role}.toml must run head -1 ${path}`);
    for (const token of TOKENS[role] ?? ['VERDICT: PASS', 'VERDICT: CHANGES']) {
      assert.ok(profile.includes(`\`${token}\``), `eminzo-${role}.toml must name the token ${token}`);
    }
  }
});

test('every Codex profile carries the same before-replying instruction', () => {
  for (const role of roles) {
    const profile = read(`.codex/agents/eminzo-${role}.toml`);
    assert.match(profile, /head -1/, `eminzo-${role}.toml lacks the head -1 check`);
    assert.match(profile, /rewrite the file/i, `eminzo-${role}.toml lacks the rewrite instruction`);
  }
});

// --- PR 5c: contract parity between the runtimes (core SKILL.md alone, the references, the generated workers) ---------------
const CLAUDE_SKILL = '.claude/skills/eminzo-factory/SKILL.md';
const CODEX_SKILL = '.agents/skills/eminzo-factory/SKILL.md';
const alone = (path) => readFileSync(join(repo, path), 'utf8'); // SKILL.md alone: `read` would append its references
const core = (path) => alone(path).replace(/\s+/g, ' ');
const verbs = (path) => new Set([...core(path).matchAll(/job <id> ((?:to )?[a-z-]+)/g)].map((m) => m[1]));
const coreMarkers = (path) => new Set([...alone(path).matchAll(/<!--\s*rule:\s*([a-z0-9-]+)\s*-->/g)].map((m) => m[1]));
const difference = (a, b) => [...a].filter((x) => !b.has(x)).sort();

// Provider-only content, documented here so a difference is a decision and never an accident:
//  - designs: only a Claude Code session downloads Claude artifacts, so Codex keeps the (short) no-tool rule inline
//    (marker `designs` in its core) and Claude keeps the procedure in references/designs.md.
//  - files: references/files.md (what each file under factory/ is for) is Claude-only reading.
//  - `provider`: Codex rebinds a job on rework; `design-failed`: the Codex no-tool fallback.
const PROVIDER_ONLY = { markers: { claude: [], codex: ['designs'] }, references: { claude: ['designs', 'files'], codex: [] }, verbs: { claude: [], codex: ['design-failed', 'provider'] } };

test('both skills name the same engine commands for the worker loop and every transition', () => {
  const worker = ['worker', 'worker started', 'prompt', 'prompt --with-role', 'check', 'publish', 'sync', 'lane', 'base', 'overlap', 'promote', 'merges'];
  const transitions = ['to intake', 'to spec', 'to spec-review', 'to build', 'to gate', 'to review', 'to approve', 'to merging', 'to merged', 'to rejected', 'to needs-info', 'to needs-human'];
  for (const path of [CLAUDE_SKILL, CODEX_SKILL]) {
    const text = core(path);
    for (const command of worker) assert.ok(text.includes(`job <id> ${command}`), `${path} lacks \`job <id> ${command}\` in SKILL.md`);
    for (const command of transitions) assert.ok(text.includes(`job <id> ${command}`) || text.includes(`\`${command}\``), `${path} lacks \`job <id> ${command}\``);
    assert.ok(text.includes('--with-role') && text.includes('--resume') && text.includes('Attempt:'), `${path}: the worker prompt, --resume and the Attempt line`);
  }
  assert.deepEqual(difference(verbs(CLAUDE_SKILL), verbs(CODEX_SKILL)), PROVIDER_ONLY.verbs.claude, 'engine commands only Claude names');
  assert.deepEqual(difference(verbs(CODEX_SKILL), verbs(CLAUDE_SKILL)), PROVIDER_ONLY.verbs.codex, 'engine commands only Codex names');
});

test('both skills keep the same rule markers in SKILL.md itself, except the documented provider-only ones', () => {
  const [a, b] = [coreMarkers(CLAUDE_SKILL), coreMarkers(CODEX_SKILL)];
  assert.deepEqual(difference(a, b), PROVIDER_ONLY.markers.claude);
  assert.deepEqual(difference(b, a), PROVIDER_ONLY.markers.codex);
});

test('both skills carry the same references, except the documented Claude-only ones', () => {
  const [a, b] = [new Set(referenceFiles(CLAUDE_SKILL)), new Set(referenceFiles(CODEX_SKILL))];
  assert.deepEqual(difference(a, b), PROVIDER_ONLY.references.claude);
  assert.deepEqual(difference(b, a), PROVIDER_ONLY.references.codex);
});

test('both generated workers derive their stage contracts (output files, first-line tokens) from stage-contracts.js', () => {
  const claude = read('.claude/agents/eminzo-worker.md');
  const codex = read('.codex/agents/eminzo-worker.toml');
  const stages = JSON.parse(read('factory/templates/agents.json')).worker.stages;
  assert.deepEqual(Object.keys(stages), [...WORKER_STAGES]);
  for (const stage of WORKER_STAGES) {
    const contract = stageContract(stage);
    const tokens = [...stages[stage].tokens.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const [runtime, text] of [['claude', claude], ['codex', codex]]) {
      assert.ok(text.includes(contract.output), `${runtime} worker does not name ${contract.output}`);
      for (const extra of contract.alsoWrites) assert.ok(text.includes(extra), `${runtime} worker does not name ${extra}`);
      for (const token of tokens) assert.ok(text.includes(token), `${runtime} worker does not name the token ${token}`);
    }
    for (const token of tokens) assert.equal(acceptsFirstLine(stage, token.replace('<title>', 'Title')), true, `${stage}: ${token}`);
  }
});
