// Review fixes for hosted jobs: the rejection comment names the related repository, a shared needs-human label stays while another job
// of the same origin needs a person, overlap compares files only inside one repository, git stderr is sanitized, and the checks of a
// hosted job (another repository's code) run without the machine's secrets.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HID, hostedAt, ok } from './helpers/hosted-job.js';
import { repo as ENGINE } from './helpers/delegation-harness.js';
import { relatedCheckout } from './helpers/hosted-checkout.js';
import { pr } from './helpers/fake-gh-repos.js';
import { githubBody } from '../factory/lib/job.js';
import { createHostedWorktree } from '../factory/lib/hosted.js';
import { overlaps } from '../factory/lib/overlap.js';

describe('the rejection comment', () => {
  test('names the related repository for a hosted job, in every language', () => {
    for (const lang of ['en', 'es', 'pt']) {
      assert.match(githubBody(lang, 'pr-closed', { id: HID, pr: 4, repo: 'acme/docs' }), /acme\/docs#4/, lang);
      assert.doesNotMatch(githubBody(lang, 'pr-closed', { id: '007-x', pr: 5 }), /#5.*#5|\/.*#5/s, lang);
      assert.match(githubBody(lang, 'pr-closed', { id: '007-x', pr: 5 }), /#5/, lang);
    }
  });

  test('to rejected on a hosted job posts it on the origin issue with the related repository', () => {
    const h = hostedAt({ stage: 'awaiting-merge', repos: { 'acme/docs': { labels: ['factory'], issues: [], prs: [pr(4, { state: 'CLOSED' })] } } });
    h.patch((j) => { j.pr = 4; });
    ok(h.job('to', 'rejected'));
    assert.match(h.t.mainIssue().comments.at(-1).body, /acme\/docs#4/);
  });
});

describe('the shared needs-human label', () => {
  const parked = () => {
    const h = hostedAt({ stage: 'spec' });
    ok(h.job('to', 'needs-human', '--note', 'stuck'));
    return h;
  };
  const hasLabel = (h) => h.t.mainIssue().labels.some((l) => l.name === 'factory:needs-human');

  test('stays on the origin issue while the origin job still needs a person', () => {
    const h = parked();
    assert.ok(hasLabel(h));
    h.t.patch((j) => { j.stage = 'needs-human'; j.parked_from = 'spec'; });
    ok(h.job('to', 'spec'));
    assert.equal(h.hjob().stage, 'spec');
    assert.ok(hasLabel(h), 'the origin job is still in needs-human');
  });

  test('is removed when nobody else of that origin needs a person', () => {
    const h = parked();
    ok(h.job('to', 'spec'));
    assert.equal(hasLabel(h), false);
  });
});

describe('overlap compares files only inside one repository', () => {
  const write = (root, id, design) => {
    mkdirSync(join(root, 'factory/jobs', id), { recursive: true });
    writeFileSync(join(root, 'factory/jobs', id, 'spec.md'), `# Spec\n\n## Design\n${design}\n\n## Acceptance criteria\n- AC-1: x\n`);
  };
  const hostedIn = (id, repo) => ({ id, stage: 'awaiting-merge', hosted: { repo, name: repo.split('/')[1] } });
  const setupRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'factory-overlap-'));
    write(root, '007-main', '- `README.md`: x');
    write(root, '007-hosted-docs', '- `README.md`: x');
    write(root, '008-hosted-api', '- `README.md`: x');
    write(root, '009-other', '- `README.md`: x');
    return root;
  };

  test('a hosted job and the main repository share no file just by path', () => {
    const root = setupRoot();
    assert.deepEqual(overlaps(root, { id: '007-main', stage: 'build', lane: 'normal' }, [hostedIn('007-hosted-docs', 'acme/docs')]), []);
    assert.deepEqual(overlaps(root, hostedIn('007-hosted-docs', 'acme/docs'), [{ id: '007-main', stage: 'awaiting-merge' }]), []);
  });

  test('hosted jobs of different repositories share nothing, of the same repository they do', () => {
    const root = setupRoot();
    const docs = { ...hostedIn('007-hosted-docs', 'acme/docs'), stage: 'build' };
    assert.deepEqual(overlaps(root, docs, [hostedIn('008-hosted-api', 'acme/api')]), []);
    assert.deepEqual(overlaps(root, docs, [hostedIn('009-other', 'ACME/docs')]).map((o) => o.id), ['009-other']);
  });

  test('two ordinary jobs still overlap', () => {
    const root = setupRoot();
    assert.deepEqual(overlaps(root, { id: '009-other', stage: 'build' }, [{ id: '007-main', stage: 'awaiting-merge' }]).map((o) => o.id), ['007-main']);
  });
});

describe('git messages of a hosted operation', () => {
  test('a failing fetch is reported without control characters', () => {
    const docs = relatedCheckout();
    const dir = mkdtempSync(join(tmpdir(), 'factory-ssh-'));
    const ssh = join(dir, 'ssh');
    writeFileSync(ssh, "#!/bin/sh\nprintf '\\033[31mfatal: boom\\007\\n' >&2\nexit 1\n");
    chmodSync(ssh, 0o755);
    const saved = { ...process.env };
    Object.assign(process.env, docs.env, { GIT_SSH_COMMAND: ssh });
    try {
      assert.throws(() => createHostedWorktree({ checkout: docs.path, worktree: join(dir, 'wt'), id: '007-hosted-docs', repo: 'acme/docs' }), (err) => {
        assert.match(err.message, /could not fetch origin/);
        assert.match(err.message, /repository exists/);
        assert.doesNotMatch(err.message, /[\u0000-\u001f\u007f]/);
        return true;
      });
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

describe('the checks of a hosted job', () => {
  test('run without the secrets of the machine and the factory environment', () => {
    const probe = 'node -e "const bad = [\'GH_TOKEN\',\'GITHUB_TOKEN\',\'GH_ENTERPRISE_TOKEN\',\'ANTHROPIC_API_KEY\',\'OPENAI_API_KEY\',\'FACTORY_DISCORD_WEBHOOK_URL\',\'FACTORY_GH\'].filter((k) => process.env[k]); if (bad.length) { console.log(\'LEAK \' + bad.join()); process.exit(3); } console.log(\'clean env\')"';
    const h = hostedAt({ files: { 'package.json': JSON.stringify({ name: 'docs', scripts: { test: probe } }), 'README.md': '# docs\n' } });
    h.commit();
    h.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; });
    const env = { ...h.t.env, GH_TOKEN: 'a', GITHUB_TOKEN: 'b', GH_ENTERPRISE_TOKEN: 'c', ANTHROPIC_API_KEY: 'd', OPENAI_API_KEY: 'e', FACTORY_DISCORD_WEBHOOK_URL: 'https://example.invalid/hook' };
    const res = spawnSync('sh', [join(ENGINE, 'factory/bin/gate'), HID], { encoding: 'utf8', cwd: h.t.root, env });
    const report = h.read('round-1/checks.md');
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}\n${report}`);
    assert.match(report, /clean env/);
    assert.doesNotMatch(report, /LEAK [A-Z]/);
  });
});
