// A job at intake that names related repositories, for the context worktree tests (built on repos-job.js).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, git, ok, setup } from './repos-job.js';

export { ID, MAIN, git, ok };

export const INTAKE = (repos) => `ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\n\n## Scope\nThe history.\n\n## Repositories\n${repos}\n\n## Reason\nClear.\n`;

// A plan of api and the main repository only: docs stays a read-only context repository.
export const SPEC_API = [
  '# Spec: payment history', '', '## Goal', 'Show the detail.', '',
  '## Repositories',
  '1. api: provides; add GET /payments/{id}/detail',
  `2. ${MAIN}: consumes; show the detail in the history`,
  '', '## Contract', 'api adds GET /payments/{id}/detail; additive only.', '',
  '## Acceptance criteria',
  '### api', '- AC-1: the endpoint answers.',
  `### ${MAIN}`, '- AC-2: the history shows it.', '',
].join('\n');

/** A job at intake whose intake.md names `repos`; `t.toSpec()` moves it to spec. */
export function atIntake(options = {}) {
  const t = setup({ stage: 'intake', ...options });
  t.patch((j) => { delete j.intake; delete j.agents; delete j.models; });
  t.toSpec = (repos) => {
    writeFileSync(join(t.jobDir, 'intake.md'), INTAKE(repos));
    return t.job(ID, 'to', 'spec');
  };
  t.approve = (spec) => {
    const sha256 = createHash('sha256').update(spec).digest('hex');
    writeFileSync(join(t.jobDir, 'spec.md'), spec);
    t.patch((j) => { j.stage = 'spec-review'; j.spec_posted = { sha256, at: new Date().toISOString() }; j.spec_approval = { sha256, by: 'alice', at: new Date().toISOString() }; });
  };
  t.origin = (name) => join(t.shared, 'origins/acme', `${name}.git`);
  /** A new commit on the base of a related repository, pushed to its remote. */
  t.advance = (name, file = 'NEW.md') => {
    const c = t.checkout(name);
    writeFileSync(join(c, file), 'new\n');
    git(c, 'add', '-A');
    git(c, 'commit', '-qm', `add ${file}`);
    git(c, 'push', '-q', t.origin(name), 'main');
    git(c, 'reset', '-q', '--hard', 'HEAD~1'); // the local folder stays behind the remote
  };
  t.ctx = (name) => join(t.root, '.worktrees/context', name, ID);
  t.prompt = () => t.job(ID, 'prompt').stdout;
  return t;
}
