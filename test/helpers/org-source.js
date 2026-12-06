// A throwaway organization source for tests: a local bare repository with a tag and a branch, and a throwaway HOME.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();

/** `{ bare, work, home, tag, sha, commit(files, tag?) }`: v1 is tagged on the first commit, `main` is the branch. */
export function orgSource(files = { 'standards/security.md': '# Security\nNever log tokens.\n', 'standards/api/rest.md': '# REST\n', 'other/skip.md': 'not copied\n' }) {
  const base = mkdtempSync(join(tmpdir(), 'org-src-'));
  const bare = join(base, 'eng-standards.git');
  const work = join(base, 'work');
  const home = join(base, 'home');
  mkdirSync(home);
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'clone', '-q', bare, work);
  const src = {
    bare, work, home,
    commit(change, tag) {
      for (const [p, text] of Object.entries(change)) {
        if (text === null) { git(work, 'rm', '-q', p); continue; }
        if (typeof text === 'object') { mkdirSync(dirname(join(work, p)), { recursive: true }); symlinkSync(text.link, join(work, p)); continue; }
        mkdirSync(dirname(join(work, p)), { recursive: true });
        writeFileSync(join(work, p), text);
      }
      git(work, 'add', '-A');
      git(work, 'commit', '-q', '-m', 'standards');
      if (tag) git(work, 'tag', tag);
      git(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main', '--tags');
      return git(work, 'rev-parse', 'HEAD');
    },
  };
  src.sha = src.commit(files, 'v1');
  return src;
}
