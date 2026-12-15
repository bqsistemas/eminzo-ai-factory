// `eminzo enable`: adds the factory to the repository of the current directory as a pull request,
// with only the repository's own files (no engine code): factory/config.json (pinned to this
// engine's minor), factory/checks.sh (detected from the stack), a first draft of factory/project.md,
// the factory's .gitignore lines and `Bash(eminzo:*)` in .claude/settings.json. The checks and
// the stack detection are cli/src/installer (shared with the Eminzo desktop installer). After the pull request is
// merged, `/eminzo-factory setup` finishes project.md and creates the labels.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { parseBaseRef } from './base-ref.js';
import { gitHelp, helpLocale } from './git-help.js';
import { preflight } from './installer/preflight.js';
import { normalizeGithubRemote } from './installer/remote.js';
import { acPattern, detectChecks } from './installer/checks.js';
import { gitignoreText } from './installer/plan.js';
import { CliError, engineFolder, hasCommittedEngine } from './paths.js';
import { minorRange } from './semver.js';

export const ENABLE_BRANCH = 'chore/enable-factory';
export const COMMIT_MESSAGE = 'chore: enable software factory';
export const PERMISSION = 'Bash(eminzo:*)';
/** Every path enable may write, in the order it writes them. */
export const FOOTPRINT = ['factory/config.json', 'factory/checks.sh', 'factory/project.md', '.gitignore', '.claude/settings.json'];

const SAFE_REF = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;
const SAFE_TITLE = /^[A-Za-z0-9._-]{1,100}$/;

const firstLine = (s) => String(s ?? '').trim().split('\n')[0] ?? '';

/** The settings text with PERMISSION allowed, or null when it is already there. Refuses a file that is not a JSON object. */
export function settingsText(current) {
  let settings = {};
  if (current !== null) {
    try {
      settings = JSON.parse(current);
    } catch (err) {
      throw new CliError(`.claude/settings.json is not valid JSON (${err.message}); fix it and run eminzo enable again`);
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new CliError('.claude/settings.json must be a JSON object');
  }
  const permissions = settings.permissions ?? {};
  if (typeof permissions !== 'object' || Array.isArray(permissions)) throw new CliError('.claude/settings.json: permissions must be an object');
  const allow = permissions.allow ?? [];
  if (!Array.isArray(allow)) throw new CliError('.claude/settings.json: permissions.allow must be a list');
  if (allow.includes(PERMISSION)) return null;
  return `${JSON.stringify({ ...settings, permissions: { ...permissions, allow: [...allow, PERMISSION] } }, null, 2)}\n`;
}

/** factory/config.json from the engine's template: `engine` first, then the template with repo and base filled. */
export function configText(template, { repoUrl, defaultBranch, version, stack, suite, base }) {
  const filled = template.split('__REPO__').join(repoUrl).split('__BASE__').join(base ?? `origin/${defaultBranch}`);
  const config = { engine: minorRange(version), ...JSON.parse(filled) };
  if (Array.isArray(suite) && suite.length && config.checks) config.checks = { ...config.checks, suite_commands: suite };
  if (stack && config.selfcheck) config.selfcheck = { ...config.selfcheck, ac_pattern: acPattern(stack) };
  return `${JSON.stringify(config, null, 2)}\n`;
}

function prBody({ version, stack, files, kept, baseBranch = null }) {
  return [
    `Enables the Eminzo software factory in this repository (eminzo ${version}). The engine is not copied:`,
    'it is the `eminzo` command (`npm i -g @eminzo/factory`, then `eminzo install`).',
    '',
    '## Files',
    '',
    ...files.map((f) => `- \`${f}\``),
    ...(kept.length ? ['', `Kept as they are on ${baseBranch ? `\`${baseBranch}\`` : 'the default branch'}: ${kept.map((f) => `\`${f}\``).join(', ')}.`] : []),
    '',
    `\`factory/checks.sh\` was detected for the \`${stack}\` stack: review it, the gate runs it on every job.`,
    `\`factory/config.json\` pins the engine to \`${minorRange(version)}\`; every developer runs the factory with that engine.`,
    '',
    '## After merging',
    '',
    baseBranch ? `1. Pull \`${baseBranch}\`.` : '1. Pull the default branch.',
    '2. Run `/eminzo-factory setup` (Codex: `$eminzo-factory setup`): it creates the labels and completes `factory/project.md`.',
    '3. Label an issue `factory` and run `/eminzo-factory issue <n>`.',
    '',
  ].join('\n');
}

/** @returns {Promise<number>} exit status */
export async function enable({ dist, version, env = process.env, cwd = process.cwd(), dryRun = false, json = false, base: wantedBase = null, out = process.stdout }) {
  const gh = env.FACTORY_GH || 'gh';
  // `--base <remote>/<branch>`: checked before any git or gh call. Without it everything starts from the default branch, as always.
  const wanted = wantedBase === null ? null : parseBaseRef(wantedBase, { code: 2, what: '--base' });
  // One JSON object for tools (eminzo enable --json), or lines for a person.
  const report = (result, lines) => {
    if (json) out.write(`${JSON.stringify(result)}\n`);
    else for (const line of lines) out.write(`${line}\n`);
  };
  const failChecks = (problems) => {
    report({ ok: false, problems }, problems.flatMap((p) => [`FAIL ${p.message}`, ...(p.commands ?? []).map((c) => `  ${c}`)]));
    return 1;
  };
  let root = null;
  const run = (cmd, args, opts = {}) => {
    const res = spawnSync(cmd, args, { cwd: root ?? cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
    return { code: res.error ? 1 : res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr || res.error?.message || '' };
  };
  const git = (...args) => run('git', args);
  const helpFor = (res) => gitHelp(res.stderr, helpLocale(env));
  const must = (res, what) => {
    if (res.code !== 0) throw new CliError(`${what} failed: ${firstLine(res.stderr) || firstLine(res.stdout) || `exit ${res.code}`}`, 1, helpFor(res));
    return res;
  };

  // Preflight: the same facts and messages as the desktop installer.
  const top = run('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (top.code !== 0) return failChecks(preflight({ isGitRepo: false }));
  root = top.stdout.trim();
  const gitDir = firstLine(git('rev-parse', '--absolute-git-dir').stdout);
  const commonDir = firstLine(git('rev-parse', '--path-format=absolute', '--git-common-dir').stdout);
  if (gitDir && commonDir && gitDir !== commonDir) {
    throw new CliError(`this is a linked worktree; run eminzo enable in the main checkout (${dirname(commonDir)})`);
  }
  if (existsSync(join(root, 'factory', 'config.json'))) {
    throw new CliError(hasCommittedEngine(root)
      ? 'this repository already commits its own factory engine (a desktop install); eminzo runs that engine as it is'
      : 'the factory is already enabled here (factory/config.json exists); run /eminzo-factory setup, or eminzo doctor');
  }

  const branch = firstLine(git('rev-parse', '--abbrev-ref', 'HEAD').stdout) || null;
  const hasCommits = git('rev-parse', '--verify', '-q', 'HEAD').code === 0;
  const symbolic = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  let defaultBranch = symbolic.code === 0 ? firstLine(symbolic.stdout).replace(/^origin\//, '') || null : null;
  // With no local commits the repository is empty as far as enable cares: no network call needed.
  if (!defaultBranch && hasCommits) {
    const view = run(gh, ['repo', 'view', '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name']);
    defaultBranch = view.code === 0 ? firstLine(view.stdout) || null : null;
  }
  const remote = git('config', '--get', 'remote.origin.url');
  const ignored = git('check-ignore', '--', ...FOOTPRINT.filter((p) => p !== '.gitignore'));
  const facts = {
    isGitRepo: true,
    clean: git('status', '--porcelain').stdout.trim() === '',
    branch,
    defaultBranch,
    ...(wanted ? { baseBranch: wanted.branch } : {}),
    remoteUrl: remote.code === 0 ? firstLine(remote.stdout) || null : null,
    ghAuthed: run(gh, ['auth', 'status']).code === 0,
    nodeVersion: process.versions.node,
    ignoredPaths: ignored.code === 0 ? ignored.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [],
    installing: existsSync(join(root, 'factory', '.installing')),
  };
  // Origin has no branches: gh says the repository is empty, or ls-remote lists no heads.
  const remoteIsEmpty = () => {
    if (firstLine(run(gh, ['repo', 'view', '--json', 'isEmpty', '-q', '.isEmpty']).stdout) === 'true') return true;
    // Never wait for a person or a network: no prompt, and a hung remote is not an empty one.
    const heads = run('git', ['ls-remote', '--heads', 'origin'], { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, timeout: 20_000, killSignal: 'SIGKILL' });
    return heads.code === 0 && heads.stdout.trim() === '';
  };
  const problems = preflight(facts);
  if (!defaultBranch && facts.remoteUrl && (!hasCommits || remoteIsEmpty())) {
    const current = firstLine(git('symbolic-ref', '--short', 'HEAD').stdout);
    const ref = SAFE_REF.test(current) && !current.includes('..') ? current : 'main';
    const folder = basename(root);
    // Two different cases: a repository with no commit at all, and one that has commits here but none on GitHub yet.
    problems.push(hasCommits
      ? {
        code: 'empty-repo',
        message: 'GitHub has no commits for this repository yet: push your branch, then enable the factory.',
        commands: [`git push -u origin ${ref}`],
      }
      : {
        code: 'empty-repo',
        message: 'This repository has no commits yet. Push a first commit to GitHub (for example a README), then enable the factory.',
        commands: [
          `[ -e README.md ] || echo "# ${SAFE_TITLE.test(folder) ? folder : 'README'}" > README.md`,
          'git add README.md',
          'git commit -m "chore: initial commit"',
          `git push -u origin ${ref}`,
        ],
      });
  } else if (!defaultBranch && facts.remoteUrl) {
    problems.push({ code: 'no-default-branch', message: 'The default branch of origin is unknown (no origin/HEAD and gh could not tell). Run "git remote set-head origin --auto" and try again.' });
  }
  if (problems.length) return failChecks(problems);
  const repoUrl = normalizeGithubRemote(facts.remoteUrl);
  const slug = repoUrl.replace('https://github.com/', '');

  // Everything is computed from origin/<base branch> (the default one, or the one of --base), the commit the branch starts from,
  // never from the local checkout (which may be behind), so the pull request can only add the factory's lines.
  const baseBranch = wanted?.branch ?? defaultBranch;
  if (wanted) {
    const heads = git('ls-remote', '--exit-code', '--heads', 'origin', baseBranch);
    if (heads.code === 2) throw new CliError(`the branch ${baseBranch} does not exist on origin (--base ${wanted.base}): push it, or enable from the default branch without --base`);
    must(heads, 'git ls-remote origin');
  }
  must(git('fetch', '-q', 'origin', baseBranch), `git fetch origin ${baseBranch}`);
  const base = `origin/${baseBranch}`;
  const atBase = (rel) => git('cat-file', '-e', `${base}:${rel}`).code === 0;
  const showBase = (rel) => {
    const res = git('show', `${base}:${rel}`);
    return res.code === 0 ? res.stdout : null;
  };
  if (atBase('factory/config.json')) {
    throw new CliError(`${base} already has factory/config.json: the factory is enabled there; pull ${baseBranch} and run /eminzo-factory setup`);
  }
  let packageJson = null;
  try { packageJson = JSON.parse(showBase('package.json') ?? 'null'); } catch { /* not JSON: no node stack */ }
  const checks = detectChecks({
    files: git('ls-tree', '--name-only', base).stdout.split('\n').filter(Boolean),
    packageJson,
    read: (f) => showBase(f) ?? '',
  });
  const engine = engineFolder(dist);
  const generatesChecks = !atBase('factory/checks.sh'); // a checks.sh already on the base is hand-written: its suite is not ours to name
  const config = configText(readFileSync(join(engine, 'templates', 'config.json'), 'utf8'), { repoUrl, defaultBranch, version, stack: checks.stack, suite: generatesChecks ? checks.suite : [], base: wanted?.base });
  const gitignoreBefore = showBase('.gitignore');
  const settingsBefore = showBase('.claude/settings.json');
  const gitignoreAdd = gitignoreText(gitignoreBefore);
  const settings = settingsText(settingsBefore);
  const kept = ['factory/checks.sh', 'factory/project.md'].filter(atBase);
  const files = ['factory/config.json', 'factory/checks.sh', 'factory/project.md']
    .filter((f) => !kept.includes(f))
    .concat(gitignoreAdd ? ['.gitignore'] : [], settings ? ['.claude/settings.json'] : []);

  const plan = { repo: slug, base: baseBranch, branch: ENABLE_BRANCH, engine: minorRange(version), stack: checks.stack, files, kept };
  if (dryRun) {
    report({ ok: true, dryRun: true, ...plan }, [
      ...files.map((f) => `write ${f}`),
      ...kept.map((f) => `keep ${f} (already on ${base})`),
      `dry run: would open a pull request from ${ENABLE_BRANCH} into ${baseBranch} on ${slug}; nothing was written`,
    ]);
    return 0;
  }

  let branchTaken = git('show-ref', '--verify', '--quiet', `refs/heads/${ENABLE_BRANCH}`).code === 0;
  if (!branchTaken) {
    const remoteBranch = git('ls-remote', '--exit-code', '--heads', 'origin', ENABLE_BRANCH);
    // 2 is "no such branch"; any other failure is only worth reporting when the guide explains it (SSH authentication).
    if (remoteBranch.code !== 0 && remoteBranch.code !== 2 && helpFor(remoteBranch)) must(remoteBranch, 'git ls-remote origin');
    branchTaken = remoteBranch.code === 0;
  }
  if (branchTaken) throw new CliError(`the branch ${ENABLE_BRANCH} already exists (here or on origin); merge or close its pull request, delete the branch, then run eminzo enable again`);

  must(git('checkout', '-q', '-b', ENABLE_BRANCH, base), `git checkout -b ${ENABLE_BRANCH}`);
  const createdDirs = [];
  let committed = false;
  try {
    const put = (rel, text, mode) => {
      const file = join(root, rel);
      for (let d = dirname(file), missing = []; ; d = dirname(d)) {
        if (existsSync(d)) { createdDirs.push(...missing.reverse()); break; }
        missing.push(d);
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      if (mode) chmodSync(file, mode);
    };
    put('factory/config.json', config);
    if (files.includes('factory/checks.sh')) put('factory/checks.sh', checks.script, 0o755);
    if (files.includes('factory/project.md')) {
      const init = spawnSync(process.execPath, [join(engine, 'lib', 'init.js')], {
        cwd: root, env: { ...env, EMINZO_ENGINE: engine, EMINZO_VERSION: version, FACTORY_ROOT: root }, encoding: 'utf8',
      });
      if (init.status !== 0) throw new CliError(`drafting factory/project.md failed: ${firstLine(init.stderr) || `exit ${init.status}`}`);
    }
    if (gitignoreAdd) put('.gitignore', `${gitignoreBefore ?? ''}${gitignoreAdd}`);
    if (settings) put('.claude/settings.json', settings);

    must(git('add', '--', ...files), 'git add');
    must(git('commit', '-q', '-m', COMMIT_MESSAGE), 'git commit');
    committed = true;
  } catch (err) {
    // Nothing was committed: remove what this run created, restore what it changed, go back.
    git('reset', '-q');
    for (const rel of files) {
      if (atBase(rel)) git('checkout', '-q', '--', rel);
      else rmSync(join(root, rel), { force: true });
    }
    for (const dir of createdDirs.reverse()) { try { rmdirSync(dir); } catch { /* not empty */ } }
    git('checkout', '-q', branch);
    git('branch', '-D', ENABLE_BRANCH);
    throw err;
  }

  try {
    const pushed = git('push', '-q', '-u', 'origin', ENABLE_BRANCH);
    if (pushed.code !== 0) {
      throw new CliError(`git push origin ${ENABLE_BRANCH} failed: ${firstLine(pushed.stderr) || `exit ${pushed.code}`}. `
        + `The commit is on the local branch ${ENABLE_BRANCH}: push it and open the pull request, or delete the branch and run eminzo enable again`, 1, helpFor(pushed));
    }
    const pr = run(gh, ['pr', 'create', '--repo', slug, '--base', baseBranch, '--head', ENABLE_BRANCH, '--title', COMMIT_MESSAGE,
      '--body', prBody({ version, stack: checks.stack, files, kept, baseBranch: wanted ? baseBranch : null })]);
    if (pr.code !== 0) {
      throw new CliError(`gh pr create failed: ${firstLine(pr.stderr) || `exit ${pr.code}`}. The branch ${ENABLE_BRANCH} is pushed: `
        + `open the pull request with: gh pr create --repo ${slug} --base ${baseBranch} --head ${ENABLE_BRANCH} --fill`);
    }
    const url = pr.stdout.split('\n').map((l) => l.trim()).filter((l) => /^https:\/\/\S+$/.test(l)).at(-1) ?? null;
    report({ ok: true, url, ...plan }, [
      url ?? firstLine(pr.stdout),
      `Merge it, pull ${baseBranch}, then run /eminzo-factory setup (Codex: $eminzo-factory setup).`,
    ]);
    return 0;
  } finally {
    if (committed) git('checkout', '-q', branch);
  }
}
