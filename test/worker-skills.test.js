// Worker-first PR 3b: both orchestrator skills drive intake, spec and build through the job worker only, and run the engine
// check before every worker transition. No classic intake, spec-writer or builder agent is left in either skill.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readText } from './helpers/skill-text.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readText(rel);
const SKILLS = { claude: '.claude/skills/eminzo-factory/SKILL.md', codex: '.agents/skills/eminzo-factory/SKILL.md' };
const loop = (text) => text.slice(text.indexOf('<!-- rule: worker-loop -->'), text.indexOf('<!-- rule: worker-loop -->') + 2600);

describe('both skills', () => {
  for (const [name, path] of Object.entries(SKILLS)) {
    const text = read(path);

    test(`${name}: no classic intake, spec-writer or builder agent is spawned or resumed`, () => {
      assert.doesNotMatch(text, /eminzo-(intake|spec-writer|builder)/);
      assert.doesNotMatch(text, /fresh builder|spawn the builder|resume the builder|the builder is one named agent/i);
    });

    test(`${name}: carries the worker-loop rule with worker, check, --with-role and --resume`, () => {
      assert.match(text, /<!-- rule: worker-loop -->/);
      const rule = loop(text);
      assert.match(rule, /eminzo-worker/);
      assert.match(rule, /factory\/bin\/job <id> worker`/);
      assert.match(rule, /factory\/bin\/job <id> check/);
      assert.match(rule, /--with-role/);
      assert.match(rule, /--resume/);
      assert.match(rule, /at most twice/);
      assert.match(rule, /only on `ok <stage>/);
    });

    test(`${name}: the build step runs check before to gate, and intake and spec go through the worker`, () => {
      assert.match(text, /(run `job <id> check`; only on `ok build` run `job <id> to gate`|after `job <id> check`, go straight to `job <id> to gate`)/i);
      assert.match(text, /\*\*intake\*\*: run the (job )?worker at `intake`/);
      assert.match(text, /\*\*spec\*\*: (send|run) the (job )?worker/);
    });

    test(`${name}: a rejected spec or plan sends the worker back once, never respawns a spec writer`, () => {
      assert.doesNotMatch(text, /respawn the spec writer/i);
      assert.match(text, /send the worker back once|start a fresh worker once/);
    });
  }
});

describe('Claude skill', () => {
  const text = read(SKILLS.claude);
  test('one worker per job, spawned with parameters the Agent tool has, continued with SendMessage, routed model', () => {
    const rule = loop(text);
    assert.match(rule, /`eminzo-worker-<id>`/);
    assert.match(rule, /subagent_type: "eminzo-worker"/);
    assert.match(rule, /description: "eminzo-worker-<id>"/);
    assert.doesNotMatch(rule, /run_in_background/, 'subagents already run in the background; the parameter does not exist');
    assert.doesNotMatch(rule, /`name: "eminzo-worker-<id>"`,/, 'name is optional: only when the Agent tool offers it');
    assert.match(rule, /only if the Agent tool offers a `name`/);
    assert.match(rule, /agent id/);
    assert.doesNotMatch(text, /run_in_background/);
    assert.match(rule, /SendMessage/);
    assert.match(rule, /session: new/);
  });
  test('records every fresh worker with its reason, including the recovery after a human park', () => {
    const rule = loop(text);
    for (const reason of ['first', 'runtime', 'model-escalation', 'lost-session', 'recovery']) assert.match(rule, new RegExp(reason), reason);
    assert.match(rule, /worker started <reason>/);
    assert.match(text, /## Resume[^]*SendMessage[^]*--resume[^]*lost-session/);
  });
  test('a later round or failed gate sends the prompt without the role', () => {
    assert.match(text, /`job <id> prompt` \(no role: the worker keeps it\)/);
  });
});

describe('Codex skill', () => {
  const text = read(SKILLS.codex);
  test('starts a fresh worker per stage and round with --with-role --resume, recorded as stage', () => {
    const rule = loop(text);
    assert.match(rule, /FRESH worker/);
    assert.match(rule, /prompt --with-role --resume/);
    assert.match(rule, /worker started stage/);
    assert.doesNotMatch(rule, /SendMessage/);
  });
  test('names the worker profile, not the stage agents', () => {
    assert.match(text, /\(`eminzo-worker`, `eminzo-review-security`/);
  });
});

// PR 3c: the build Bash is sandboxed, so git writes go through `publish`, merges the sandbox cannot do are the orchestrator's,
// a refused sandbox is parked (never retried) and `rebaseline` is human-only.
describe('sandbox rules in both skills', () => {
  for (const [name, path] of Object.entries(SKILLS)) {
    const text = read(path);
    const i = text.indexOf('<!-- rule: sandbox -->');
    const rule = i < 0 ? '' : text.slice(i, i + 1200);

    test(`${name}: the worker publishes only through \`job <id> publish\`; the orchestrator never commits for it`, () => {
      assert.match(rule, /only (with|through) `job <id> publish`/);
      assert.match(rule, /you never commit for it/);
    });
    test(`${name}: a BLOCKED merge is run by the orchestrator in the job worktree, then build is resent`, () => {
      assert.match(rule, /STATUS: BLOCKED` naming a merge/);
      assert.match(rule, /base sync/);
      assert.match(rule, /project\.md/);
      assert.match(rule, /yourself in the job worktree[^]*(resend|send) (the )?build/);
    });
    test(`${name}: a refused OS sandbox or unverifiable source parks the job without retry`, () => {
      assert.match(rule, /OS sandbox/);
      assert.match(rule, /cannot verify the source/);
      assert.match(rule, /park with `needs-human`[^]*no retry/);
    });
    test(`${name}: rebaseline is human-only`, () => {
      assert.match(rule, /`job <id> rebaseline` is human-only/);
    });
  }
  test('Codex names its refusal, Claude names any OS sandbox refusal', () => {
    assert.match(read(SKILLS.codex), /refused: build needs a verified OS sandbox for codex/);
    assert.match(read(SKILLS.claude), /`refused: \.\.\. OS sandbox`/);
  });
});

describe('sandbox parks that name the OS sandbox', () => {
  for (const [name, path] of Object.entries(SKILLS)) {
    const text = read(path);
    const rule = text.slice(text.indexOf('<!-- rule: sandbox -->'), text.indexOf('<!-- rule: sandbox -->') + 1500);
    test(`${name}: a BLOCKED build.md naming the OS sandbox parks, never promotes or retries`, () => {
      assert.match(rule, /`STATUS: BLOCKED os-sandbox: <reason>`[^]*never `promote`[^]*no retry/);
    });
  }
  test('the builder role writes the pinned token', () => {
    assert.match(read('factory/roles/builder.md'), /write `STATUS: BLOCKED os-sandbox: <reason>`/);
  });
  test('Codex step 4 defers a BLOCKED build to the sandbox rule', () => {
    assert.match(read(SKILLS.codex), /On `STATUS: BLOCKED`, follow the sandbox rule above first/);
  });
});

// Drift guard: what the skills tell an orchestrator to run or expect must exist in the engine.
describe('skills do not cite engine commands or refusals that no longer exist', () => {
  const usage = /const USAGE = '([^']*)'/.exec(read('factory/lib/job.js'))[1];
  const lib = ['job', 'source-state', 'stage-contracts', 'worker-session', 'isolation', 'sandbox', 'stage-guard']
    .map((f) => read(`factory/lib/${f}.js`)).join('\n').replaceAll('${provider}', 'codex'); // a template cites the runtime the skill names
  for (const [name, path] of Object.entries(SKILLS)) {
    const text = read(path);
    test(`${name}: every cited \`job ...\` command word is in USAGE`, () => {
      const cited = [...text.matchAll(/`(?:factory\/bin\/)?job (<id> |<n> )?([a-z][a-z-]*)/g)];
      assert.ok(cited.length > 10, 'the skill cites job commands');
      for (const [, id, word] of cited) {
        const needle = id ? `job <id> ${word}` : `job ${word}`;
        assert.ok(usage.includes(needle), `${path} cites \`${needle}\`, which is not in the job USAGE`);
      }
    });
    test(`${name}: every cited refusal text exists in factory/lib`, () => {
      const cited = [...text.matchAll(/`(refused: [^`]+|cannot verify the source|the acceptance criteria in spec\.md are not valid:[^`]*)`/g)].map((m) => m[1]);
      assert.ok(cited.length >= 3, 'the skill cites refusals');
      for (const quote of cited) {
        const literal = quote.replace(/^refused: /, '').split(/\.\.\.|<[^>]*>/).map((p) => p.trim()).sort((a, b) => b.length - a.length)[0];
        if (!literal) continue;
        assert.ok(lib.includes(literal), `${path} cites \`${quote}\`, but "${literal}" is not in factory/lib`);
      }
    });
  }
});
