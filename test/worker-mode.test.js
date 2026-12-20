// Worker mode: one long-lived job worker does intake, spec and build in one context; reviewers and the approver stay as
// they are. The switch is off by default and a job keeps the mode it was created with. These tests pin the switch, the
// prompt lines, the agent definition and its generated adapters, the stage-aware hooks, the model policy and the cost booking.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { claudeAgent, codexAgent, repoAgents } from '../cli/src/adapters.js';
import { stageProblem } from '../factory/lib/ensure-output.js';
import { generate } from '../cli/scripts/sync-agents.mjs';
import { jobCostBreakdown, transcriptRole } from '../factory/lib/cost.js';
import { jobStageOf, workerStageOf } from '../factory/lib/job-stage.js';
import { workerModel } from '../factory/lib/route.js';
import { INTAKE, ok, setup } from './helpers/job-harness.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(repo, rel), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const frontmatter = (text) => /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';

describe('the switch and the config', () => {
  test('worker_mode is off by default, in this repository and in the template every repository starts from', () => {
    assert.equal(json('factory/config.json').worker_mode, false);
    assert.equal(json('factory/templates/config.json').worker_mode, false);
  });

  test('models.worker exists for the default provider and for Codex, with the existing models', () => {
    for (const rel of ['factory/config.json', 'factory/templates/config.json']) {
      const config = json(rel);
      assert.deepEqual(config.models.worker, { low: 'sonnet', medium: 'sonnet', high: 'opus' }, rel);
      assert.deepEqual(config.providers.claude.models.worker, { low: 'sonnet', medium: 'sonnet', high: 'opus' }, rel);
      assert.deepEqual(config.providers.codex.models.worker, { low: 'gpt-6-luna', medium: 'gpt-6-luna', high: 'gpt-6.1-sol' }, rel);
    }
  });

  test('workerModel picks by risk, defaults to medium, and falls back to the builder routing without models.worker', () => {
    const config = json('factory/config.json');
    assert.equal(workerModel(config, 'claude'), 'sonnet');
    assert.equal(workerModel(config, 'claude', 'low'), 'sonnet');
    assert.equal(workerModel(config, 'claude', 'high'), 'opus');
    assert.equal(workerModel(config, 'codex', 'high'), 'gpt-6.1-sol');
    assert.throws(() => workerModel(config, 'claude', 'huge'), /unknown risk/);
    const legacy = structuredClone(config);
    delete legacy.models.worker;
    delete legacy.providers.claude.models.worker;
    assert.equal(workerModel(legacy, 'claude', 'high'), legacy.providers.claude.routing.builder.high);
  });
});

describe('the job and its prompt', { concurrency: true }, () => {
  const setConfig = (t, fn) => {
    const file = join(t.root, 'factory/config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    fn(config);
    writeFileSync(file, JSON.stringify(config));
  };
  const editJob = (t, id, fn) => {
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    const job = JSON.parse(readFileSync(file, 'utf8'));
    fn(job);
    writeFileSync(file, `${JSON.stringify(job, null, 2)}\n`);
  };
  const prompt = async (t, id) => (await t.job(id, 'prompt')).stdout;
  async function newJob(t, workerMode) {
    if (workerMode !== undefined) setConfig(t, (c) => { c.worker_mode = workerMode; });
    t.issue(7, { title: 'Header abbreviate' });
    return ok(t, await t.job('new', '7'));
  }
  const lines = (out) => out.split('\n');

  test('a job records worker_mode at new, false by default, and keeps it when the config changes later', async () => {
    const off = setup();
    const offId = await newJob(off);
    assert.equal(off.json(offId).worker_mode, false);

    const on = setup();
    const onId = await newJob(on, true);
    assert.equal(on.json(onId).worker_mode, true);
    setConfig(on, (c) => { c.worker_mode = false; });
    assert.equal(on.json(onId).worker_mode, true);
    assert.match(await prompt(on, onId), /^Stage: intake$/m, 'the job keeps its mode');
  });

  test('with the switch off the prompt has no Stage or Resume line, at any stage', async () => {
    const t = setup();
    const id = await newJob(t);
    assert.doesNotMatch(await prompt(t, id), /^(Stage|Resume):/m);
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'none'));
    ok(t, await t.job(id, 'to', 'spec'));
    assert.doesNotMatch(await prompt(t, id), /^(Stage|Resume):/m);
    assert.equal(t.json(id).worker_respawn, undefined);
  });

  test('worker mode adds Stage and a stage-based Resume line, and keeps the existing lines', async () => {
    const t = setup();
    const id = await newJob(t, true);
    const intake = await prompt(t, id);
    assert.match(intake, /^Stage: intake$/m);
    assert.match(intake, /^Resume: a fresh worker reads first .*factory\/jobs\/[^ ]+\/issue\.md/m);
    for (const kept of [/^Job folder: /m, /^Branch: factory\//m, /^Issue: #7$/m, /^Base: /m, /^Language: /m]) assert.match(intake, kept);

    t.write(id, 'intake.md', INTAKE('ACCEPT', 'low', 'none'));
    ok(t, await t.job(id, 'to', 'spec'));
    const spec = await prompt(t, id);
    assert.match(spec, /^Stage: spec$/m);
    assert.match(spec, /^Resume: a fresh worker reads first .*intake\.md and .*issue\.md$/m);

    t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
    const build = await prompt(t, id);
    assert.match(build, /^Stage: build$/m);
    const resume = lines(build).find((l) => l.startsWith('Resume:'));
    assert.match(resume, /intake\.md/);
    assert.match(resume, /spec\.md/);
    assert.doesNotMatch(resume, /build\.md/, 'round 1 has no earlier round to read');
  });

  test('the spec review counts as the spec stage, and a later round names the last round\'s notes', async () => {
    const t = setup();
    const id = await newJob(t, true);
    editJob(t, id, (job) => { job.stage = 'spec-review'; });
    assert.match(await prompt(t, id), /^Stage: spec$/m);

    editJob(t, id, (job) => { job.stage = 'build'; job.round = 2; job.lane = 'normal'; });
    const resume = lines(await prompt(t, id)).find((l) => l.startsWith('Resume:'));
    assert.match(resume, /round-1\/build\.md \(## Notes for the next round\)/);
  });

  test('a stage the worker has no work in gets no Stage line', async () => {
    const t = setup();
    const id = await newJob(t, true);
    editJob(t, id, (job) => { job.stage = 'review'; job.round = 1; });
    assert.doesNotMatch(await prompt(t, id), /^(Stage|Resume):/m);
  });

  test('intake starts on the medium worker model; the routed risk sets agents.worker and the three roles it replaces', async () => {
    const t = setup();
    const id = await newJob(t, true);
    assert.equal(t.json(id).models.intake, 'sonnet', 'medium, before the risk is known');

    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high', 'none'));
    ok(t, await t.job(id, 'to', 'spec'));
    const job = t.json(id);
    assert.equal(job.agents.worker, 'opus');
    assert.equal(job.agents.builder, 'opus');
    assert.equal(job.models.intake, 'opus');
    assert.equal(job.models['spec-writer'], 'opus');
    assert.equal(job.models.builder, 'opus');
    assert.equal(job.worker_respawn, true, 'high risk is another model than the one that ran intake');

    t.write(id, 'spec.md', '# Spec\n\n## Acceptance criteria\n- AC-1: it works.\n');
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).worker_respawn, undefined, 'it only matters between intake and the next stage');
  });

  test('no respawn when the routed model is the one that ran intake', async () => {
    const t = setup();
    const id = await newJob(t, true);
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'medium', 'none'));
    ok(t, await t.job(id, 'to', 'spec'));
    const job = t.json(id);
    assert.equal(job.agents.worker, 'sonnet');
    assert.equal(job.models['spec-writer'], 'sonnet');
    assert.equal(job.worker_respawn, undefined);
  });

  test('with the switch off the models stay as routed today and no worker model is written', async () => {
    const t = setup();
    const id = await newJob(t);
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high', 'none'));
    ok(t, await t.job(id, 'to', 'spec'));
    const job = t.json(id);
    assert.equal(Object.hasOwn(job.agents, 'worker'), false);
    assert.equal(job.models.intake, 'fable');
    assert.equal(job.worker_respawn, undefined);
  });
});

describe('the worker agent definition', () => {
  const meta = json('factory/templates/agents.json');
  const tools = (role) => new Set(meta[role].tools.split(', '));

  test('agents.json has a worker with the union of the intake, spec-writer and builder tools', () => {
    const worker = tools('worker');
    for (const role of ['intake', 'spec-writer', 'builder']) for (const tool of tools(role)) assert.ok(worker.has(tool), `worker lacks ${tool} of ${role}`);
    for (const tool of ['Edit', 'Write', 'Bash', 'TodoWrite', 'mcp__eminzo__code_explore', 'mcp__eminzo__code_callers', 'mcp__eminzo__code_impact', 'mcp__eminzo__code_node', 'mcp__eminzo__memory_search', 'mcp__eminzo__memory_get']) {
      assert.ok(worker.has(tool), `worker lacks ${tool}`);
    }
  });

  test('the worker keeps the builder protections and has a stage table with the contracts of the three roles', () => {
    assert.equal(meta.worker.protect, true);
    assert.equal(meta.worker.guardTests, true);
    assert.equal(meta.worker.readOnlyBash, 'by-stage');
    assert.deepEqual(Object.keys(meta.worker.stages), ['intake', 'spec', 'build']);
    assert.equal(meta.worker.stages.intake.regex, meta.intake.regex);
    assert.equal(meta.worker.stages.spec.regex, meta['spec-writer'].regex);
    assert.equal(meta.worker.stages.build.regex, meta.builder.regex);
    assert.deepEqual(['intake', 'spec', 'build'].map((s) => meta.worker.stages[s].file), ['intake.md', 'spec.md', 'build.md']);
  });

  test('the thin role says its stage roles are in the definition, and tells the worker to read nothing', () => {
    const role = read('factory/roles/worker.md');
    for (const heading of ['## Stage intake (role: intake)', '## Stage spec (role: spec-writer)', '## Stage build (role: builder)']) assert.ok(role.includes(heading), heading);
    assert.match(role, /`Stage:` line/);
    assert.doesNotMatch(role, /eminzo show|factory\/roles/, 'no instruction to fetch a role');
    assert.ok(role.split('\n').length < 40, 'thin');
  });

  const STAGE_ROLES = [['intake', 'intake'], ['spec', 'spec-writer'], ['build', 'builder']];

  test('the generated worker definitions embed the full text of the three stage roles, in both providers', () => {
    for (const rel of ['.claude/agents/eminzo-worker.md', '.codex/agents/eminzo-worker.toml']) {
      const text = read(rel);
      let from = 0;
      for (const [stage, role] of STAGE_ROLES) {
        const heading = `\n## Stage ${stage} (role: ${role})\n\n`;
        const at = text.indexOf(heading, from);
        assert.ok(at >= 0, `${rel}: no heading for ${stage}, or out of order`);
        assert.ok(text.indexOf(read(`factory/roles/${role}.md`).trim(), at) === at + heading.length, `${rel}: the text of ${role} is not whole under its heading`);
        from = at + heading.length;
      }
    }
  });

  test('the installed worker definitions embed them too, and name no engine path', () => {
    for (const [name, make, rel] of [['Claude', claudeAgent, '.claude/agents/eminzo-worker.md'], ['Codex', codexAgent, '.codex/agents/eminzo-worker.toml']]) {
      const text = make(read(rel), { role: read('factory/roles/worker.md'), roleName: 'worker', version: '9.9.9' });
      for (const [stage, role] of STAGE_ROLES) {
        assert.ok(text.includes(`## Stage ${stage} (role: ${role})`), `${name}: ${stage}`);
        const first = read(`factory/roles/${role}.md`).trim().split('\n')[0];
        assert.ok(text.includes(first.replace(/factory\/bin\/([a-z][a-z-]*)/g, 'eminzo $1')), `${name}: the text of ${role}`);
      }
      assert.doesNotMatch(text, /factory\/(bin|lib|roles|skill|templates)\//, `${name}: an engine path`);
    }
  });

  test('a stage that embeds a role needs the text of that role', () => {
    const source = { meta: structuredClone(meta), claude: read('factory/templates/agent-claude.md'), codex: read('factory/templates/agent-codex.toml'), shared: read('factory/templates/agent-shared.md') };
    assert.throws(() => repoAgents(source), /worker stage intake embeds role "intake", but no text was given/);
    delete source.meta.worker.stages.build.role;
    assert.throws(() => repoAgents({ ...source, roles: {} }), /worker stage build needs a "role"/);
  });

  test('sync-agents generates the Claude and Codex adapters, committed and in sync', () => {
    assert.ok(existsSync(join(repo, '.claude/agents/eminzo-worker.md')));
    assert.ok(existsSync(join(repo, '.codex/agents/eminzo-worker.toml')));
    const { drifted, stale } = generate(repo);
    assert.deepEqual(drifted, []);
    assert.deepEqual(stale, []);
  });

  test('the Claude worker has a stage-aware Stop hook, the protect and guard hooks, and a stage-aware read-only shell', () => {
    const text = read('.claude/agents/eminzo-worker.md');
    assert.match(frontmatter(text), /^name: eminzo-worker$/m);
    assert.match(text, /command: "\\"\$CLAUDE_PROJECT_DIR\\"\/factory\/bin\/ensure-output --by-stage"/);
    assert.match(text, /command: '"\$CLAUDE_PROJECT_DIR"\/factory\/bin\/protect-tests'/);
    assert.match(text, /command: '"\$CLAUDE_PROJECT_DIR"\/factory\/bin\/guard-tests'/);
    assert.match(text, /command: '"\$CLAUDE_PROJECT_DIR"\/factory\/bin\/read-only-bash --by-stage'/);
  });

  test('the generator needs a file and a regex for each stage of a staged role', () => {
    const source = { meta: structuredClone(meta), claude: read('factory/templates/agent-claude.md'), codex: read('factory/templates/agent-codex.toml'), shared: read('factory/templates/agent-shared.md') };
    source.roles = Object.fromEntries(['intake', 'spec-writer', 'builder'].map((r) => [r, read(`factory/roles/${r}.md`)]));
    assert.doesNotThrow(() => repoAgents(source));
    delete source.meta.worker.stages.spec.regex;
    assert.throws(() => repoAgents(source), /worker stage spec needs a "file" and a "regex"/);
  });
});

describe('the stage-aware hooks', () => {
  const ID = '007-demo-job';
  const ensureOutput = join(repo, 'factory/bin/ensure-output');
  const readOnlyBash = join(repo, 'factory/bin/read-only-bash');

  /** A main checkout with a job at `stage` and the transcript of a worker whose first prompt names the job. */
  function fixture(stage) {
    const root = tempDir('worker-hooks-');
    const job = join(root, 'factory/jobs', ID);
    mkdirSync(job, { recursive: true });
    writeFileSync(join(job, 'job.json'), JSON.stringify({ id: ID, stage }));
    const transcript = join(tempDir('worker-transcript-'), 'agent.jsonl');
    writeFileSync(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: `Job folder: ${job}/\nBranch: factory/${ID}\nStage: ${stage}\n` } })}\n`);
    return { root, job, transcript };
  }
  const env = (fx) => ({ ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: fx.root });
  const ensure = (fx) => spawnSync(ensureOutput, ['--by-stage'], { encoding: 'utf8', input: JSON.stringify({ agent_transcript_path: fx.transcript }), env: env(fx) });
  const bash = (fx, command, withTranscript = true) => spawnSync('sh', [readOnlyBash, '--by-stage'], {
    encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, ...(withTranscript ? { agent_transcript_path: fx.transcript } : {}) }),
    env: env(fx),
  });

  test('jobStageOf reads job.json, and workerStageOf maps the spec review to spec', () => {
    const fx = fixture('spec');
    assert.equal(jobStageOf(`factory/jobs/${ID}`, fx.root), 'spec');
    assert.equal(jobStageOf('factory/jobs/../../etc', fx.root), null, 'only a plain job folder is read');
    assert.equal(jobStageOf(`factory/jobs/999-missing`, fx.root), null);
    assert.equal(workerStageOf('spec-review'), 'spec');
    assert.equal(workerStageOf('build'), 'build');
    assert.equal(workerStageOf('review'), null);
    assert.equal(workerStageOf(undefined), null);
  });

  test('ensure-output --by-stage expects the file of the job\'s stage, with that stage\'s first line', () => {
    const intake = fixture('intake');
    const missing = ensure(intake);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /intake\.md is missing/);
    writeFileSync(join(intake.job, 'intake.md'), 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\n');
    assert.equal(ensure(intake).status, 0);
    writeFileSync(join(intake.job, 'intake.md'), 'MAYBE\n');
    assert.equal(ensure(intake).status, 2);

    const spec = fixture('spec');
    writeFileSync(join(spec.job, 'intake.md'), 'ACCEPT\n'); // the earlier stage's file does not satisfy this stage
    const noSpec = ensure(spec);
    assert.equal(noSpec.status, 2);
    assert.match(noSpec.stderr, /spec\.md is missing/);
    writeFileSync(join(spec.job, 'spec.md'), '# Spec: Dark mode\n\n## Acceptance criteria\n\n- AC-1 [test]: the toggle switches the theme\n');
    assert.equal(ensure(spec).status, 0);

    const review = fixture('spec-review');
    assert.match(ensure(review).stderr, /spec\.md is missing/, 'spec-review is the spec stage');

    const build = fixture('build');
    assert.match(ensure(build).stderr, /build\.md is missing/);
    writeFileSync(join(build.job, 'build.md'), 'STATUS: READY\n');
    assert.equal(ensure(build).status, 0);
    writeFileSync(join(build.job, 'build.md'), 'STATUS: BLOCKED reason\n');
    assert.equal(ensure(build).status, 0);
  });

  const SPEC_OK = '# Spec: Dark mode\n\n## Acceptance criteria\n\n- AC-1 [test]: the toggle switches the theme\n';

  test('ensure-output --by-stage blocks an intake.md the engine would refuse, with the engine\'s message, and passes a valid one', () => {
    const fx = fixture('intake');
    writeFileSync(join(fx.job, 'intake.md'), 'ACCEPT\n\nRISK: low\nSURFACES: none\nRESCOPED: no\n');
    const blank = ensure(fx);
    assert.equal(blank.status, 2);
    assert.match(blank.stderr, /intake\.md line 2: expected RISK: low\|medium\|high/);
    writeFileSync(join(fx.job, 'intake.md'), 'ACCEPT\nRISK: low\nSURFACES: nowhere\nRESCOPED: no\n');
    assert.match(ensure(fx).stderr, /intake\.md line 3: unknown surface/);
    writeFileSync(join(fx.job, 'intake.md'), 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\n\nThe body.\n');
    assert.equal(ensure(fx).status, 0);
    writeFileSync(join(fx.job, 'intake.md'), 'CLARIFY\n1. Which page?\n');
    assert.equal(ensure(fx).status, 0, 'a CLARIFY is a question: it has no header');
  });

  test('ensure-output --by-stage blocks a spec.md with no readable acceptance criterion, and passes one with criteria', () => {
    const fx = fixture('spec');
    writeFileSync(join(fx.job, 'spec.md'), '# Spec: Dark mode\n\nNo criteria here.\n');
    const bad = ensure(fx);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /the acceptance criteria in spec\.md are not valid/);
    writeFileSync(join(fx.job, 'spec.md'), SPEC_OK);
    assert.equal(ensure(fx).status, 0);
  });

  test('stageProblem is the engine\'s own check: build.md has nothing beyond its first line, and other stages are unknown', () => {
    assert.equal(stageProblem('build', 'STATUS: READY\nanything'), null);
    assert.equal(stageProblem('build', 'STATUS: BLOCKED why'), null);
    assert.match(stageProblem('intake', 'ACCEPT\n\nRISK: low'), /line 2: expected RISK/);
    assert.equal(stageProblem('review', 'x'), null);
  });

  test('the other agents\' ensure-output keeps checking only the first line', () => {
    const fx = fixture('intake');
    writeFileSync(join(fx.job, 'intake.md'), 'ACCEPT\n\nno header at all\n');
    const plain = spawnSync(ensureOutput, ['{job}/intake.md', '^(ACCEPT|NEEDS-INFO|REJECT)( |$)'], { encoding: 'utf8', input: JSON.stringify({ agent_transcript_path: fx.transcript }), env: env(fx) });
    assert.equal(plain.status, 0, plain.stderr);
  });

  test('ensure-output --by-stage skips a stage the worker has no work in, and a run without a job', () => {
    assert.equal(ensure(fixture('review')).status, 0);
    const none = fixture('build');
    writeFileSync(none.transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'no job here' } })}\n`);
    assert.equal(ensure(none).status, 0);
  });

  test('read-only-bash --by-stage refuses writes at intake and spec, and allows them at build', () => {
    for (const stage of ['intake', 'spec', 'spec-review']) {
      const fx = fixture(stage);
      assert.equal(bash(fx, 'echo x > src/app.js').status, 2, stage);
      assert.equal(bash(fx, 'npm install').status, 2, stage);
      assert.equal(bash(fx, 'git grep -n foo -- src').status, 0, `${stage}: reads stay allowed`);
    }
    const build = fixture('build');
    assert.equal(bash(build, 'npm install').status, 0);
    assert.equal(bash(build, 'echo x > src/app.js').status, 0);
  });

  test('read-only-bash --by-stage allows when the stage cannot be read, and the plain hook still always refuses', () => {
    const fx = fixture('intake');
    assert.equal(bash(fx, 'npm install', false).status, 0, 'no transcript: not a worker run we can place');
    const plain = spawnSync('sh', [readOnlyBash], { encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm install' }, agent_transcript_path: fixture('build').transcript }), env: env(fx) });
    assert.equal(plain.status, 2, 'the spec writer keeps its shell read-only whatever a job says');
  });
});

describe('the skills', () => {
  test('both skills carry the worker-mode section and rule marker, with the resume rules of their runtime', () => {
    const claude = read('.claude/skills/eminzo-factory/SKILL.md');
    const codex = read('.agents/skills/eminzo-factory/SKILL.md');
    for (const text of [claude, codex]) {
      assert.match(text, /^## Worker mode$/m);
      assert.match(text, /<!-- rule: worker-mode -->/);
      assert.match(text, /worker_mode: true/);
      assert.match(text, /worker_respawn/);
    }
    assert.match(claude, /eminzo-worker-<id>/);
    assert.match(claude, /SendMessage/);
    assert.match(codex, /no resume/i);
  });
});

describe('cost', () => {
  const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
  const write = (file) => JSON.stringify({ type: 'assistant', message: { id: 'm0', role: 'assistant', content: [{ type: 'tool_use', name: 'Write', input: { file_path: file } }] } });
  const assistant = (id, model, [input, output]) => JSON.stringify({
    type: 'assistant',
    message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
  });
  const entries = (...lines) => lines.map((l) => JSON.parse(l));
  const PROMPT = (stage) => `Job folder: factory/jobs/004-dark-mode/\nBranch: factory/004-dark-mode\nIssue: #4\nStage: ${stage}\nResume: a fresh worker reads first x\n`;

  test('a worker transcript is booked as eminzo-worker, never as intake by the file it wrote first', () => {
    assert.equal(transcriptRole('eminzo-worker', []), 'eminzo-worker');
    const lines = entries(user(PROMPT('intake')), write('/main/factory/jobs/004-dark-mode/intake.md'));
    assert.equal(transcriptRole(undefined, lines), 'eminzo-worker');
    const noStage = entries(user('Job folder: factory/jobs/004-dark-mode/\nBranch: factory/004-dark-mode\n'), write('/main/factory/jobs/004-dark-mode/intake.md'));
    assert.equal(transcriptRole(undefined, noStage), 'intake', 'a separate intake agent is still booked by its file');
  });

  test('the job cost carries the worker under its own role and still totals every transcript', () => {
    const prices = { sonnet: { input: 3, output: 15, cache_write: 3.75, cache_read: 0.3 } };
    const worker = `${[user(PROMPT('build')), write('/main/factory/jobs/004-dark-mode/build.md'), assistant('w1', 'claude-sonnet-4-5', [1000, 2000])].join('\n')}\n`;
    const reviewer = `${[user('Job folder: factory/jobs/004-dark-mode/\nRound folder: factory/jobs/004-dark-mode/round-1/\nBranch: factory/004-dark-mode\n'), assistant('r1', 'claude-sonnet-4-5', [100, 400])].join('\n')}\n`;
    const result = jobCostBreakdown([{ text: worker, agentType: 'eminzo-worker' }, { text: reviewer, agentType: 'eminzo-review-code' }, { text: worker.replace('Stage: build', 'Stage: spec') }], '004-dark-mode', prices);
    assert.ok(result.by_role['eminzo-worker'] > 0);
    assert.equal(Object.hasOwn(result.by_role, 'intake'), false);
    assert.equal(Object.hasOwn(result.by_role, 'builder'), false);
    const sum = Object.values(result.by_role).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - result.cost_usd) < 1e-9);
  });
});
