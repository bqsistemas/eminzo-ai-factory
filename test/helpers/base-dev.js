// Moves a job-harness fixture to a base that is not the default branch of its origin: GitHub's default stays `main`,
// the factory's `base` becomes `origin/dev`, and `dev` exists on the fake origin. The fake gh is wrapped so
// `issue close` can be made to fail, and its calls stay in the same log as every other gh call.
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { git } from './job-harness.js';

export function useDevBase(t, { base = 'origin/dev' } = {}) {
  const file = join(t.root, 'factory/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.base = base;
  writeFileSync(file, JSON.stringify(config));
  git(t.root, 'add', 'factory/config.json');
  git(t.root, 'commit', '-q', '-m', 'chore: base');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'push', '-q', 'origin', 'main:dev');
  git(t.root, 'fetch', '-q', 'origin');

  const inner = join(t.dir, 'gh-inner');
  renameSync(t.gh, inner);
  const failClose = join(t.dir, 'close-fails');
  writeFileSync(t.gh, `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const res = spawnSync(${JSON.stringify(inner)}, args, { stdio: 'inherit' });
if (args[0] === 'issue' && args[1] === 'close' && fs.existsSync(${JSON.stringify(failClose)})) {
  process.stderr.write('HTTP 500: could not close\\n');
  process.exit(1);
}
process.exit(res.status ?? 1);
`);
  chmodSync(t.gh, 0o755);
  return {
    failClose() { writeFileSync(failClose, 'x'); },
  };
}

/** The gh calls made after `since` calls, as `<a> <b> <n>` lines. */
export const names = (t, since = 0) => t.calls().slice(since).map(({ args }) => args.slice(0, 3).join(' '));
