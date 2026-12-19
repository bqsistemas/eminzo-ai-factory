// A bare remote, clones of it (one per "machine"), a stateful fake gh and learning records, for the tests of the shared
// learning branch. Nothing here touches a real remote or GitHub.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.js';
import { tempHomeEnv } from './temp-home.js';

export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e.x',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e.x',
};
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const PROJECT = '# Project context\n\n## Stack\n\n- Node\n';

/** The fake gh: `pr list` answers from state.json, `pr create` opens the PR, `pr edit` records the body. Every call is logged. */
const FAKE_GH = (dir) => `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const state = ${JSON.stringify(join(dir, 'gh-state.json'))};
const s = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) : { open: false };
const i = args.indexOf('--body-file');
fs.appendFileSync(${JSON.stringify(join(dir, 'gh.jsonl'))}, JSON.stringify({ args, body: i >= 0 ? fs.readFileSync(args[i + 1], 'utf8') : undefined }) + '\\n');
if (args[0] === 'pr' && args[1] === 'list') process.stdout.write(JSON.stringify(s.open ? [{ number: 7 }] : []));
else if (args[0] === 'pr' && args[1] === 'create') { fs.writeFileSync(state, JSON.stringify({ open: true })); process.stdout.write('https://github.com/o/r/pull/7\\n'); }
else if (args[0] === 'pr' && args[1] === 'edit') process.stdout.write('https://github.com/o/r/pull/7\\n');
else { process.stderr.write('unexpected gh call\\n'); process.exit(1); }
`;

/** A bare origin with main (config + project.md), a fake gh, and `clone(name)` for each machine. */
/** `records` (path -> text) are committed on main, like records a team already merged. */
export function makeWorld({ records = {} } = {}) {
  const dir = tempDir('factory-learnings-');
  const origin = join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(dir, 'seed');
  git(dir, 'clone', '-q', origin, seed);
  git(seed, 'checkout', '-q', '-b', 'main');
  mkdirSync(join(seed, 'factory'), { recursive: true });
  writeFileSync(join(seed, 'factory/project.md'), PROJECT);
  for (const [path, text] of Object.entries(records)) {
    mkdirSync(join(seed, path, '..'), { recursive: true });
    writeFileSync(join(seed, path), text);
  }
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'push', '-q', 'origin', 'main');
  const gh = join(dir, 'gh');
  writeFileSync(gh, FAKE_GH(dir));
  chmodSync(gh, 0o755);
  const logFile = join(dir, 'gh.jsonl');
  writeFileSync(logFile, '');
  const clone = (name) => {
    const root = join(dir, name);
    git(dir, 'clone', '-q', origin, root);
    mkdirSync(join(root, 'factory'), { recursive: true });
    writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main' }));
    return { root, config: { base: 'origin/main' }, gh, env: { ...process.env, ...GIT_ENV, ...tempHomeEnv(dir), FACTORY_ROOT: root, FACTORY_GH: gh } };
  };
  return {
    dir, origin, gh, clone,
    calls: () => readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    /** The files of a path on a remote ref. */
    tree: (ref, path = 'factory/learnings') => git(origin, 'ls-tree', '-r', '--name-only', ref, '--', path).split('\n').filter(Boolean),
    show: (ref, path) => git(origin, 'show', `${ref}:${path}`),
    sha: (ref) => { try { return git(origin, 'rev-parse', '--verify', '--quiet', ref); } catch { return ''; } },
  };
}

/** A record text in the shape buildLearning writes. */
export function recordText({ id, date = '2026-12-06', outcome = 'merged', rounds = 1, gate = [], lessons = [] }) {
  const section = (title, items) => (items.length ? [`## ${title}`, ...items.map((i) => `- ${i}`)] : []);
  return [`# Learning: ${id}`, `Issue: #41 · Outcome: ${outcome} · Rounds: ${rounds} · Finished: ${date} · Engine: 0.4.0 · Guidance: none`,
    ...section('Gate', gate), ...section('Lessons', lessons)].join('\n') + '\n';
}

/** A finished local job: job.json plus its learning.md (omit `record: false` for an old job without one). */
export function addJob(root, spec, { record = true } = {}) {
  const folder = join(root, 'factory/jobs', spec.id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'job.json'), JSON.stringify({ id: spec.id, stage: spec.outcome ?? 'merged', round: spec.rounds ?? 1, finished: `${spec.date ?? '2026-12-06'}T10:00:00Z` }));
  if (record) writeFileSync(join(folder, 'learning.md'), recordText(spec));
}
