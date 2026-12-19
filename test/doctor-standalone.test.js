// `eminzo doctor` (ADR 0005): the environment, the runtimes, the standalone install, the tools and the repository, each check ok,
// warn, error or info, every one that is not ok with the exact command that fixes it. Run here against a temp HOME, fake gh,
// fake Claude Code and Codex, and a real install.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { checks, doctor } from '../cli/src/doctor.js';
import { renderDoctor } from '../cli/src/doctor-render.js';
import { install } from '../cli/src/install.js';
import { addBlock, pathBlock } from '../cli/src/path-setup.js';
import { runProbe } from '../cli/src/probe.js';
import { launcherPath } from '../cli/src/launcher.js';
import { readCurrent } from '../cli/src/self-install.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
let dist;
before(() => { dist = join(tempDir('eminzo-doc-dist-'), 'dist'); build({ out: dist }); });

/** A tiny stand-in for the CLI package: the real self-install copies it, so the doctor sees a real copy and launcher in milliseconds. */
function tinyPackage() {
  const root = tempDir('eminzo-doc-pkg-');
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'bin/eminzo.js'), `if (process.argv[2] === '--version') console.log('${version}');\n`);
  writeFileSync(join(root, 'dist/build.json'), '{}');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version }));
  return { root, dist: join(root, 'dist') };
}
const tiny = tinyPackage();

const AUTH = (scopes) => `github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n  - Token scopes: ${scopes}\n`;

/** A fake `gh`: `--version` prints a version, `auth status` prints `auth` and exits with `code`. */
function fakeGh(dir, { code = 0, scopes = `'gist', 'read:org', 'repo'`, versionText = 'gh version 2.62.0 (2026-01-01)' } = {}) {
  const file = join(dir, 'gh');
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${versionText}'; exit 0; fi\nif [ "$1" = "auth" ]; then ${code === 0 ? `printf '%b' ${JSON.stringify(AUTH(scopes))}` : `echo 'You are not logged into any GitHub hosts.' >&2`}; exit ${code}; fi\nexit 0\n`);
  chmodSync(file, 0o755);
  return file;
}

/** A machine where eminzo is installed through the launcher, with Claude Code and Codex, a signed-in gh and the folder on the PATH. */
function machine(opts = {}) {
  const dir = tempDir('eminzo-doc-');
  const home = join(dir, 'home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.claude.json'), '{}');
  writeFileSync(join(home, '.codex/config.toml'), '');
  const tools = join(dir, 'tools');
  mkdirSync(tools);
  const gh = fakeGh(tools, opts.gh);
  const nodeDir = join(dir, 'nodebin');
  mkdirSync(nodeDir);
  writeFileSync(join(nodeDir, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  chmodSync(join(nodeDir, 'node'), 0o755);
  const env = { HOME: home, PATH: [join(home, '.eminzo/bin'), fakeAgentClis(dir), tools, nodeDir, '/usr/bin', '/bin'].join(delimiter), FACTORY_GH: gh, SHELL: '/bin/zsh', FAKE_CLI_LOG: join(dir, 'calls.log') };
  const out = { text: '', write(s) { this.text += s; } };
  install({ dist, version, home, env, out, self: { root: tiny.root, dist: tiny.dist } });
  // The probes that start a real program of this machine (git, which can be an Xcode shim, and the launcher, which starts a real Node)
  // are answered here, so a loaded suite cannot time them out. The fake gh, Claude Code and Codex are cheap scripts and stay real.
  const probes = (realLauncher) => (file, args, o) => {
    if (file === 'git') return { ok: true, status: 0, stdout: 'git version 2.45.0\n', stderr: '', missing: false, timedOut: false };
    if (!realLauncher && file === launcherPath(home)) return { ok: true, status: 0, stdout: `${version}\n`, stderr: '', missing: false, timedOut: false };
    return runProbe(file, args, o);
  };
  const run = ({ realLauncher = false, ...extra } = {}) => checks({ version, home, env: { ...env, ...extra.env }, cwd: dir, runProbe: probes(realLauncher), ...extra });
  const byId = (r, id) => r.results.find((c) => c.id === id);
  const report = (r, id) => r.report.find((c) => c.id === id);
  return { dir, home, env, tools, gh, run, byId, report };
}

test('a healthy machine has no warnings and no errors, and every check has a status, a group and a label', () => {
  const m = machine();
  const r = m.run();
  const bad = r.report.filter((c) => c.status === 'warn' || c.status === 'error');
  assert.deepEqual(bad.map((c) => `${c.id}: ${c.status}`), []);
  assert.ok(r.report.every((c) => ['ok', 'warn', 'error', 'info'].includes(c.status) && c.group && c.label));
  for (const id of ['node', 'node_launcher', 'git', 'gh', 'gh_scopes', 'runtime_claude', 'runtime_codex', 'cli_copy', 'launcher', 'path_bin', 'path', 'adapters', 'mcp_claude', 'mcp_codex']) assert.ok(m.byId(r, id), id);
  assert.match(m.byId(r, 'gh').detail, /2\.62\.0/);
  assert.match(m.byId(r, 'gh').detail, /signed in/);
  assert.deepEqual(r.report.filter((c) => c.status !== 'ok' && c.status !== 'info').length, 0);
});

test('gh missing is an error with the install link; FACTORY_GH is honoured', () => {
  const m = machine();
  const r = m.run({ env: { FACTORY_GH: join(m.dir, 'nope') } });
  assert.equal(m.report(r, 'gh').status, 'error');
  assert.equal(m.byId(r, 'gh').level, 'fail');
  assert.match(m.report(r, 'gh').fix, /cli\.github\.com/);
  assert.ok(m.byId(r, 'gh_scopes') === undefined || m.report(r, 'gh_scopes').status === 'info');
  assert.match(m.byId(machine().run(), 'gh').detail, /FACTORY_GH/);
});

test('gh not signed in is an error whose fix is gh auth login', () => {
  const m = machine({ gh: { code: 1 } });
  const r = m.run();
  assert.equal(m.report(r, 'gh').status, 'error');
  assert.equal(m.report(r, 'gh').fix, 'gh auth login');
  assert.equal(m.byId(r, 'gh').level, 'fail');
});

test('token scopes without repo or read:org are a warning with gh auth refresh', () => {
  const m = machine({ gh: { scopes: `'gist'` } });
  const r = m.run();
  assert.equal(m.report(r, 'gh_scopes').status, 'warn');
  assert.equal(m.report(r, 'gh_scopes').fix, 'gh auth refresh -s repo,read:org');
  const only = machine({ gh: { scopes: `'repo'` } });
  assert.equal(only.report(only.run(), 'gh_scopes').fix, 'gh auth refresh -s read:org');
});

test('scopes: none, an empty list or no line is information, not a missing scope; write:org and admin:org satisfy read:org', () => {
  for (const scopes of ['none', '', `'none'`]) {
    const m = machine({ gh: { scopes } });
    assert.equal(m.report(m.run(), 'gh_scopes').status, 'info', JSON.stringify(scopes));
  }
  for (const org of ['write:org', 'admin:org']) {
    const m = machine({ gh: { scopes: `'repo', '${org}'` } });
    assert.equal(m.report(m.run(), 'gh_scopes').status, 'ok', org);
  }
  const only = machine({ gh: { scopes: `'write:org'` } });
  assert.equal(only.report(only.run(), 'gh_scopes').fix, 'gh auth refresh -s repo');
});

test('a gh that does not answer in time is "timed out", not "not found"', () => {
  const m = machine();
  writeFileSync(m.gh, '#!/bin/sh\nsleep 5\n');
  const r = m.run({ ghTimeout: 200 });
  assert.match(m.byId(r, 'gh').detail, /timed out/);
  assert.doesNotMatch(m.byId(r, 'gh').detail, /not found/);
  assert.equal(m.report(r, 'gh').status, 'error');
});

test('optional tools that are not installed are information (·), not ok', () => {
  const m = machine();
  const r = m.run();
  assert.equal(m.report(r, 'tool_codegraph').status, 'info');
  assert.equal(m.byId(r, 'tool_codegraph').level, 'ok');
  assert.match(renderDoctor({ ...r, version, cols: 100, color: false }), /· CodeGraph/);
});

test('an old Node is an error, and the launcher\'s recorded node is checked against 22.13 too', () => {
  const m = machine();
  const old = m.run({ nodeVersion: '20.11.0' });
  assert.equal(m.report(old, 'node').status, 'error');
  assert.equal(m.byId(old, 'node').level, 'fail');
  assert.match(m.report(old, 'node').fix, /22\.13/);
  const current = readCurrent(m.home);
  assert.match(m.byId(m.run(), 'node_launcher').detail, new RegExp(current.nodeVersion.replace(/\./g, '\\.')));
  const file = join(m.home, '.eminzo/cli/current.json');
  writeFileSync(file, `${JSON.stringify({ ...current, node: '/gone/node' }, null, 2)}\n`);
  const gone = m.run();
  assert.equal(m.report(gone, 'node_launcher').status, 'warn', 'a recorded node that is gone still works through the PATH node');
  assert.equal(m.report(gone, 'node_launcher').fix, 'eminzo install');
});

test('the runtimes are detected with their versions; a missing one is info, and none at all is a warning', () => {
  const m = machine();
  for (const [name, text] of [['claude', '2.1.4 (Claude Code)'], ['codex', 'codex-cli 0.9.1']]) {
    writeFileSync(join(m.dir, 'fakebin', name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${text}'; exit 0; fi\nexit 0\n`);
  }
  const r = m.run();
  assert.match(m.byId(r, 'runtime_claude').detail, /2\.1\.4/);
  assert.match(m.byId(r, 'runtime_codex').detail, /0\.9\.1/);
  const nobody = machine();
  rmSync(join(nobody.dir, 'fakebin'), { recursive: true });
  rmSync(join(nobody.home, '.claude.json'));
  rmSync(join(nobody.home, '.claude'), { recursive: true });
  rmSync(join(nobody.home, '.codex'), { recursive: true });
  const none = nobody.run();
  assert.equal(nobody.report(none, 'runtime_claude').status, 'info');
  assert.equal(nobody.report(none, 'runtimes').status, 'warn');
});

test('the CLI copy: missing is a warning, an older version a warning, a changed entry an error', () => {
  const m = machine();
  const entry = join(m.home, '.eminzo/cli', readCurrent(m.home).entry);
  const original = readFileSync(entry, 'utf8');
  writeFileSync(entry, '// tampered');
  const bad = m.run();
  assert.equal(m.report(bad, 'cli_copy').status, 'error');
  assert.equal(m.report(bad, 'cli_copy').fix, 'eminzo install --force');
  writeFileSync(entry, original);
  const current = readCurrent(m.home);
  writeFileSync(join(m.home, '.eminzo/cli/current.json'), `${JSON.stringify({ ...current, version: '0.0.1' }, null, 2)}\n`);
  const old = m.run();
  assert.equal(m.report(old, 'cli_copy').status, 'warn');
  assert.match(m.byId(old, 'cli_copy').detail, /0\.0\.1/);
  rmSync(join(m.home, '.eminzo/cli'), { recursive: true });
  const missing = m.run();
  assert.equal(m.report(missing, 'cli_copy').status, 'warn');
  assert.equal(m.report(missing, 'cli_copy').fix, 'eminzo install');
});

test('the launcher: missing or not executable is an error once the copy exists; with no valid Node it says so', () => {
  const m = machine();
  assert.equal(m.report(m.run(), 'launcher').status, 'ok');
  chmodSync(launcherPath(m.home), 0o644);
  assert.equal(m.report(m.run(), 'launcher').status, 'error');
  rmSync(launcherPath(m.home));
  const missing = m.run();
  assert.equal(m.report(missing, 'launcher').status, 'error');
  assert.equal(m.report(missing, 'launcher').fix, 'eminzo install');

  const n = machine();
  const current = readCurrent(n.home);
  writeFileSync(join(n.home, '.eminzo/cli/current.json'), `${JSON.stringify({ ...current, node: '/gone/node' }, null, 2)}\n`);
  const noNode = n.run({ realLauncher: true, env: { PATH: `${join(n.home, '.eminzo/bin')}${delimiter}/usr/bin${delimiter}/bin` } });
  assert.equal(n.report(noNode, 'launcher').status, 'error');
  assert.match(n.byId(noNode, 'launcher').detail, /needs Node 22\.13 or newer/);
});

test('the PATH is one check (ids path and path_bin, same status): ok on the PATH, warn when only another copy resolves, error when nothing does', () => {
  const m = machine();
  const ok = m.run();
  assert.equal(m.report(ok, 'path').status, 'ok');
  assert.equal(m.report(ok, 'path_bin').status, 'ok');
  const none = m.run({ env: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', HOME: m.home } });
  for (const id of ['path', 'path_bin']) {
    assert.equal(m.report(none, id).status, 'error', id);
    assert.equal(m.report(none, id).fix, 'export PATH="$HOME/.eminzo/bin:$PATH"');
  }
  assert.equal(m.byId(none, 'path').level, 'fail');
  assert.match(m.byId(none, 'path').detail, /skills and agents call `eminzo`/);
  assert.doesNotMatch(m.byId(none, 'path').detail, /MCP|Claude Code and Codex call/);
  const npm = join(m.dir, 'npmbin');
  mkdirSync(npm);
  writeFileSync(join(npm, 'eminzo'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(npm, 'eminzo'), 0o755);
  const other = m.run({ env: { PATH: `${npm}:/usr/bin:/bin` } });
  assert.equal(m.report(other, 'path').status, 'warn');
  assert.equal(m.report(other, 'path_bin').status, 'warn');
  const text = renderDoctor({ ...none, version, cols: 100, color: false });
  assert.equal(text.split('\n').filter((l) => /eminzo on PATH/.test(l)).length, 1, 'the alias is not drawn twice');
});

test('MCP: a registration that runs the launcher is ok; a launcher that is gone, a bare eminzo that does not resolve and a missing path are errors or warnings with the fix', () => {
  const m = machine();
  const ok = m.run();
  assert.equal(m.report(ok, 'mcp_claude').status, 'ok');
  assert.equal(m.report(ok, 'mcp_codex').status, 'ok');

  rmSync(launcherPath(m.home));
  const gone = m.run();
  assert.equal(m.report(gone, 'mcp_claude').status, 'error');
  assert.match(m.byId(gone, 'mcp_claude').detail, /does not exist/);
  assert.equal(m.report(gone, 'mcp_claude').fix, 'eminzo install');

  const legacy = machine();
  writeFileSync(join(legacy.home, '.claude.json'), JSON.stringify({ mcpServers: { eminzo: { type: 'stdio', command: 'eminzo', args: ['mcp'] }, 'eminzo-web': { type: 'http', url: 'https://x.test/mcp' } } }));
  const resolves = legacy.run();
  assert.equal(legacy.report(resolves, 'mcp_claude').status, 'warn', 'bare eminzo resolves through the PATH: it works, but depends on the active Node');
  const nowhere = legacy.run({ env: { PATH: '/usr/bin:/bin' } });
  assert.equal(legacy.report(nowhere, 'mcp_claude').status, 'error');
  assert.match(legacy.byId(nowhere, 'mcp_claude').detail, /does not resolve/);

  const foreign = machine();
  writeFileSync(join(foreign.home, '.claude.json'), JSON.stringify({ mcpServers: { eminzo: { command: '/gone/bin/mcp', args: ['x'] } } }));
  assert.equal(foreign.report(foreign.run(), 'mcp_claude').status, 'warn');
  assert.match(foreign.byId(foreign.run(), 'mcp_claude').detail, /\/gone\/bin\/mcp/);
});

test('a stale npm copy ahead of the launcher on the PATH is a warning that says which one wins', () => {
  const m = machine();
  const npm = join(m.dir, 'npmbin');
  mkdirSync(npm);
  writeFileSync(join(npm, 'eminzo'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(npm, 'eminzo'), 0o755);
  const r = m.run({ env: { PATH: `${npm}${delimiter}${m.env.PATH}` } });
  assert.equal(m.report(r, 'shadow').status, 'warn');
  assert.ok(m.byId(r, 'shadow').detail.includes(join(npm, 'eminzo')));
  assert.match(m.byId(r, 'shadow').detail, /wins/);
  assert.match(m.report(r, 'shadow').fix, /npm uninstall -g @eminzo\/factory/);
  const behind = m.run({ env: { PATH: `${m.env.PATH}${delimiter}${npm}` } });
  assert.equal(m.report(behind, 'shadow').status, 'info');
  assert.equal(m.byId(m.run(), 'shadow'), undefined, 'no other copy: no check');
});

test('every check that is not ok or info has an exact fix, and external text is cleaned', () => {
  const m = machine({ gh: { code: 1 } });
  writeFileSync(m.gh, `#!/bin/sh\necho 'gh version 2.62.0 \u001b]0;pwn\u0007\u001b[31mred'\nexit 1\n`);
  const r = m.run({ env: { PATH: '/usr/bin:/bin' } });
  for (const c of r.report.filter((x) => x.status === 'warn' || x.status === 'error')) assert.ok(c.fix, `${c.id} has a fix`);
  assert.doesNotMatch(JSON.stringify(r.results), /\u001b/);
});

// ---------- render ----------

const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');
const width = (line) => [...strip(line)].length;

test('render: header, rule, boxed sections, a closing summary; never wider than the terminal at 80 or 120 columns', () => {
  const m = machine({ gh: { code: 1 } });
  const r = m.run();
  for (const cols of [80, 120]) {
    const text = renderDoctor({ ...r, version, cols, color: false });
    const lines = text.split('\n');
    assert.match(lines[0], new RegExp(`^eminzo / doctor\\s+v${version.replace(/\./g, '\\.')}$`));
    assert.ok(lines.every((l) => width(l) <= cols), `no line wider than ${cols}`);
    for (const title of ['Environment', 'Runtimes', 'Install', 'Tools']) assert.match(text, new RegExp(`┌─ ${title} ─+┐`));
    assert.match(text, /GitHub CLI\s+gh 2\.62\.0.*not signed in/);
    assert.match(text, /→ gh auth login/);
    assert.match(text.trimEnd().split('\n').at(-1), /^\d+ ok · \d+ warnings? · [1-9]\d* errors?/);
    assert.doesNotMatch(text, /\u001b/);
  }
});

test('render: color uses the brand green from the theme; NO_COLOR and non-TTY output carry no escape codes', () => {
  const m = machine();
  const r = m.run();
  const color = renderDoctor({ ...r, version, cols: 100, color: true, truecolor: true });
  assert.match(color, /\u001b\[38;2;57;255;20m/);
  assert.equal(strip(color), renderDoctor({ ...r, version, cols: 100, color: false }));
  const lines = renderDoctor({ ...r, version, cols: 100, color: false }).split('\n');
  assert.match(lines.at(-1), /^\d+ ok · 0 warnings · 0 errors/);
});

test('render: a long detail is wrapped inside its box instead of widening it', () => {
  const m = machine();
  const r = m.run();
  r.results.find((c) => c.id === 'git').detail = 'x'.repeat(300);
  const text = renderDoctor({ ...r, version, cols: 80, color: false });
  assert.ok(text.split('\n').every((l) => width(l) <= 80));
});

// ---------- the command ----------

test('doctor() prints the report, exits 1 only on errors, and --json keeps its shape with additive fields', () => {
  const m = machine();
  const out = { text: '', write(s) { this.text += s; }, isTTY: false };
  assert.equal(doctor({ version, home: m.home, env: m.env, cwd: m.dir, out }), 0);
  assert.match(out.text, /eminzo \/ doctor/);
  const json = { text: '', write(s) { this.text += s; } };
  assert.equal(doctor({ version, home: m.home, env: m.env, cwd: m.dir, json: true, out: json }), 0);
  const data = JSON.parse(json.text);
  assert.deepEqual(Object.keys(data).slice(0, 4), ['version', 'ok', 'checks', 'repository']);
  assert.ok(data.checks.every((c) => ['ok', 'warn', 'fail'].includes(c.level) && c.id && c.name && typeof c.detail === 'string'));
  assert.deepEqual(Object.keys(data.checks.find((c) => c.id === 'git')), ['id', 'level', 'name', 'detail']);
  assert.equal(typeof data.report.summary.ok, 'number');
  const broken = machine({ gh: { code: 1 } });
  assert.equal(doctor({ version, home: broken.home, env: broken.env, cwd: broken.dir, out: { write() {} } }), 1);
  const warnOnly = machine({ gh: { scopes: `'gist'` } });
  assert.equal(doctor({ version, home: warnOnly.home, env: warnOnly.env, cwd: warnOnly.dir, out: { write() {} } }), 0, 'a warning never fails the command');
});

test('a launcher folder, CLI folder or record that others can write to is a warning with the chmod', () => {
  const m = machine();
  assert.equal(m.byId(m.run(), 'permissions'), undefined, 'nothing to say when they are fine');
  chmodSync(join(m.home, '.eminzo/bin'), 0o775);
  chmodSync(join(m.home, '.eminzo/cli/current.json'), 0o666);
  const r = m.run();
  assert.equal(m.report(r, 'permissions').status, 'warn');
  assert.equal(m.report(r, 'permissions').fix, 'chmod go-w ~/.eminzo/bin ~/.eminzo/cli/current.json');
});

// ---------- the block is in the rc file but this terminal started before it ----------

const NO_BIN = '/usr/bin:/bin';
const withBlock = (m, shell, file) => { mkdirSync(join(file, '..'), { recursive: true }); addBlock(file, pathBlock(shell)); };

test('PATH: the block is in the rc but this terminal predates it: a warning that says so, with exec <shell> as the fix', () => {
  const cases = [['zsh', (h) => join(h, '.zshrc')], ['bash', (h) => join(h, '.bashrc')], ['fish', (h) => join(h, '.config/fish/conf.d/eminzo.fish')]];
  for (const [shell, rc] of cases) {
    const m = machine();
    withBlock(m, shell, rc(m.home));
    const r = m.run({ env: { PATH: NO_BIN, SHELL: `/bin/${shell}`, HOME: m.home } });
    for (const id of ['path', 'path_bin']) {
      assert.equal(m.report(r, id).status, 'warn', `${shell} ${id}: a warning, not an error`);
      assert.match(m.byId(r, id).detail, new RegExp(`added to ~/.*, but this terminal started before it; open a new terminal or run: exec ${shell}`));
      assert.equal(m.report(r, id).fix, `exec ${shell}`);
    }
    assert.equal(m.byId(r, 'path').level, 'warn');
  }
});

test('PATH: no block in any rc keeps the export line; a loaded PATH is ok', () => {
  const m = machine();
  const none = m.run({ env: { PATH: NO_BIN, SHELL: '/bin/zsh', HOME: m.home } });
  assert.equal(m.report(none, 'path').status, 'error');
  assert.equal(m.report(none, 'path').fix, 'export PATH="$HOME/.eminzo/bin:$PATH"');
  withBlock(m, 'zsh', join(m.home, '.zshrc'));
  assert.equal(m.report(m.run(), 'path').status, 'ok', 'loaded: ok whatever the rc says');
});

test('PATH: a block with no end marker is not a complete block', () => {
  const m = machine();
  writeFileSync(join(m.home, '.zshrc'), '# >>> eminzo >>>\nexport PATH=1\n');
  const r = m.run({ env: { PATH: NO_BIN, SHELL: '/bin/zsh', HOME: m.home } });
  assert.equal(m.report(r, 'path').fix, 'export PATH="$HOME/.eminzo/bin:$PATH"');
});

test('Other copies: with the block present but not loaded, the npm copy wins only in this terminal and the uninstall is still advised', () => {
  const m = machine();
  withBlock(m, 'zsh', join(m.home, '.zshrc'));
  const npm = join(m.dir, 'npmbin');
  mkdirSync(npm);
  writeFileSync(join(npm, 'eminzo'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(npm, 'eminzo'), 0o755);
  const r = m.run({ env: { PATH: [npm, ...m.env.PATH.split(delimiter).slice(1)].join(delimiter) } });
  assert.equal(m.report(r, 'shadow').status, 'warn');
  assert.match(m.byId(r, 'shadow').detail, /wins only in this terminal/);
  assert.match(m.byId(r, 'shadow').detail, /nvm use/);
  assert.match(m.report(r, 'shadow').fix, /npm uninstall -g @eminzo\/factory/);
  assert.match(m.byId(r, 'path').detail, /added to ~\/\.zshrc, but this terminal started before it/);
});

// ---------- capabilities ----------

test('Capabilities section: three rows with the exact command to change each, ids cap_*, and a tool that is on but missing is a warning', () => {
  const m = machine();
  const r = m.run();
  const ids = ['cap_clarify', 'cap_code_index', 'cap_memory'];
  for (const id of ids) { assert.ok(m.byId(r, id), id); assert.equal(m.report(r, id).group, 'capabilities'); }
  assert.equal(m.report(r, 'cap_clarify').status, 'ok');
  assert.match(m.byId(r, 'cap_clarify').detail, /on \(default\).*eminzo capabilities off clarify/);
  assert.equal(m.report(r, 'cap_code_index').status, 'info');
  assert.match(m.byId(r, 'cap_code_index').detail, /off \(default\).*eminzo capabilities on codegraph/);
  assert.match(m.byId(r, 'cap_memory').detail, /eminzo capabilities on engram/);
  writeFileSync(join(m.home, '.eminzo/config.json'), JSON.stringify({ memory: { enabled: true } }));
  const on = m.run();
  assert.equal(m.report(on, 'cap_memory').status, 'warn', 'on, but Engram is not installed');
  assert.equal(m.report(on, 'cap_memory').fix, 'eminzo install --with engram');
  assert.match(m.byId(on, 'cap_memory').detail, /on \(machine\)/);
  const text = renderDoctor({ ...on, version, cols: 100, color: false });
  assert.match(text, /┌─ Capabilities ─+┐/);
  assert.match(text, /Memory \(Engram\)/);
});
