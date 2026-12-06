// A job that waits for a person tells them the exact next step: in the GitHub NEEDS-INFO comment and in the orchestrator skills.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { githubBody } from '../factory/lib/job.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const params = { id: '001-x', decision: 'NEEDS-INFO', header: 'h', rest: 'r' };

test('the NEEDS-INFO comment says only the author replies and when the job continues', () => {
  const both = /`\/eminzo-factory run`.*Claude Code.*`\$eminzo-factory run`.*Codex/;
  const en = githubBody('en', 'intake', params);
  assert.match(en, /as its author: only the author's reply counts/);
  assert.match(en, both);
  const es = githubBody('es', 'intake', params);
  assert.match(es, /como su autor: solo cuenta la respuesta de quien lo abrió/);
  assert.doesNotMatch(es, /autor de este issue/);
  assert.match(es, both);
  const pt = githubBody('pt', 'intake', params);
  assert.match(pt, /como seu autor: só vale a resposta de quem o abriu/);
  assert.match(pt, both);
});

const SKILLS = [['.claude/skills/eminzo-factory/SKILL.md', '/eminzo-factory'], ['.agents/skills/eminzo-factory/SKILL.md', '$eminzo-factory']];
for (const [path, cmd] of SKILLS) {
  test(`${path} gives a Next line for every stage that waits for a person`, () => {
    const text = read(path);
    assert.match(text, /\*\*Next:\*\*/);
    for (const row of [
      /\| needs-info \|.*only the author's reply counts.*`gh`.*`CMD run`/,
      /\| spec-review \|.*`CMD approve-spec <n>`.*`CMD revise-spec <n> <notes>`/,
      /\| needs-human \|.*merge PR #<pr>.*`CMD run`.*`CMD rework <n>`/,
      /\| awaiting-merge \|.*job <id> merges.*`CMD run`/,
      /\| merged, rejected \|.*new issue/,
    ]) assert.match(text, new RegExp(row.source.replaceAll('CMD', cmd.replace('$', '\\$'))), String(row));
  });
}
