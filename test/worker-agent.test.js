// Worker-first PR 2: the job worker is one agent for intake, spec and build, generated for Claude Code and Codex from
// the `stages` entry of factory/templates/agents.json, with the Stop hook reading the stage from job.json.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { claudeAgent, codexAgent, repoAgents } from '../cli/src/adapters.js';
import { generate } from '../cli/scripts/sync-agents.mjs';
import { WORKER_STAGES, acceptsFirstLine, stageContract } from '../factory/lib/stage-contracts.js';
import { isKnownContract } from '../factory/lib/ensure-output.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const meta = JSON.parse(read('factory/templates/agents.json')).worker;
const CLAUDE = '.claude/agents/eminzo-worker.md';
const CODEX = '.codex/agents/eminzo-worker.toml';
const script = join(repo, 'cli/scripts/sync-agents.mjs');

const source = () => ({
  meta: JSON.parse(read('factory/templates/agents.json')),
  claude: read('factory/templates/agent-claude.md'),
  codex: read('factory/templates/agent-codex.toml'),
  shared: read('factory/templates/agent-shared.md'),
});

test('the generator produces the worker for both runtimes and the committed files match', () => {
  const { files, drifted } = generate(repo);
  assert.ok(CLAUDE in files && CODEX in files);
  assert.deepEqual(drifted, []);
});

test('the worker declares exactly the stages the engine contracts own, with their output files', () => {
  assert.deepEqual(Object.keys(meta.stages), [...WORKER_STAGES]);
  for (const stage of WORKER_STAGES) {
    const c = stageContract(stage);
    assert.equal(meta.stages[stage].file, c.output, stage);
    assert.deepEqual(meta.stages[stage].alsoWrites ?? [], c.alsoWrites, stage);
  }
});

test('the first-line tokens the worker is told to write are the ones the Stop hook accepts', () => {
  for (const stage of WORKER_STAGES) {
    const tokens = [...meta.stages[stage].tokens.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace('<title>', 'Title'));
    assert.ok(tokens.length > 0, stage);
    for (const line of tokens) assert.equal(acceptsFirstLine(stage, line), true, `${stage}: ${line}`);
    assert.equal(isKnownContract(stageContract(stage).firstLine), true, stage);
  }
});

test('Claude: the Stop hook is stage-driven and one stage-guard hook replaces protect-tests and guard-tests', () => {
  const text = read(CLAUDE);
  const stop = /Stop:\n[\s\S]*?command: (.+)\n/.exec(text)[1];
  assert.match(stop, /factory\/bin\/ensure-output --stage"$/);
  assert.doesNotMatch(stop, /\{job\}|\^/, 'no file or regex in the hook');
  const pre = /PreToolUse:\n([\s\S]*?)\nomitClaudeMd/.exec(text)[1];
  assert.equal(pre, "    - matcher: Edit|Write|MultiEdit|NotebookEdit|Bash\n      hooks:\n        - type: command\n          command: '\"$CLAUDE_PROJECT_DIR\"/factory/bin/stage-guard'\n          onFailure: block");
  assert.doesNotMatch(text, /protect-tests|guard-tests|read-only-bash/);
  assert.match(text, /^Read `factory\/roles\/worker\.md` and follow it exactly/m);
  assert.doesNotMatch(text, /head -1/, 'the Stop hook already checks the first line');
});

test('Codex: no Stop hook, so it names the output of each stage and checks it with head -1', () => {
  const text = read(CODEX);
  assert.equal(text.split("'''").length, 3);
  assert.match(text, /factory\/project\.md, factory\/roles\/worker\.md/);
  for (const stage of WORKER_STAGES) assert.ok(text.includes(`factory/jobs/<id>/${stageContract(stage).output}`), stage);
  assert.match(text, /Run `head -1` on that file/);
});

test('--check detects drift in the worker and a sync repairs it', () => {
  const root = tempDir('worker-agent-');
  for (const rel of ['factory/templates', 'factory/roles', '.claude/agents', '.codex/agents']) cpSync(join(repo, rel), join(root, rel), { recursive: true });
  writeFileSync(join(root, CLAUDE), read(CLAUDE).replace('ensure-output --stage', 'ensure-output'));
  const r = spawnSync(process.execPath, [script, '--check', '--root', root], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /eminzo-worker\.md/);
  assert.equal(spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, [script, '--check', '--root', root], { encoding: 'utf8' }).status, 0);
});

test('a stage-driven role needs its stages to name a file and first-line tokens', () => {
  const s = source();
  const bad = structuredClone(s.meta);
  delete bad.worker.stages.spec.tokens;
  assert.throws(() => repoAgents({ ...s, meta: bad }), /worker stage spec has no "tokens"/);
  const empty = structuredClone(s.meta);
  empty.worker.stages = {};
  assert.throws(() => repoAgents({ ...s, meta: empty }), /stages cannot be empty/);
});

test('installed variants: the hook calls eminzo, the role is embedded and no engine path survives', () => {
  const role = read('factory/roles/worker.md');
  const claude = claudeAgent(read(CLAUDE), { role, roleName: 'worker', version: '9.9.9' });
  assert.match(claude, /command: "?eminzo ensure-output --stage/);
  assert.match(claude, /matcher: Edit\|Write\|MultiEdit\|NotebookEdit\|Bash\n\s+hooks:\n\s+- type: command\n\s+command: '?eminzo stage-guard'?\n\s+onFailure: block\n/);
  assert.doesNotMatch(claude, /factory\/bin/);
  assert.doesNotMatch(claude, /factory\/(bin|lib|roles|templates)\//);
  assert.match(claude, /\n## Role\n\n/);
  const codex = codexAgent(read(CODEX), { role, roleName: 'worker', version: '9.9.9' });
  assert.doesNotMatch(codex, /factory\/(bin|lib|roles|templates)\//);
  assert.match(codex, /\nRole:\n\n/);
});

test('the built CLI ships the worker agent for both runtimes', () => {
  const { out } = build({ repoRoot: repo, out: tempDir('worker-agent-dist-'), version: '9.9.9' });
  for (const rel of ['adapters/claude/agents/eminzo-worker.md', 'adapters/codex/agents/eminzo-worker.toml']) {
    const text = readFileSync(join(out, rel), 'utf8');
    assert.doesNotMatch(text, /factory\/(bin|lib|roles|templates)\//, rel);
  }
});
