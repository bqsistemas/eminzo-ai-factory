// eminzo install registers the "eminzo" MCP server in Claude Code and Codex through their own commands, says so,
// and never changes anything else in their configs; uninstall removes only the entries install added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { install, installHeader, uninstall } from '../cli/src/install.js';
import { launcherPath } from '../cli/src/launcher.js';
import { claudeEntry, codexEntry, findOnPath, planMcp, registerMcp, shown } from '../cli/src/mcp-register.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
const dist = join(tempDir('eminzo-mcp-dist-'), 'dist');
build({ out: dist });

/** A temp HOME with the person's own Claude and Codex configs, and PATH with the fake CLIs only. */
function machine({ claude = true, codex = true, claudeJson, codexToml } = {}) {
  const dir = tempDir('eminzo-mcp-');
  const home = join(dir, 'home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  const userClaude = claudeJson ?? { numStartups: 42, theme: 'dark', mcpServers: { github: { type: 'stdio', command: 'gh-mcp', args: [] } }, projects: { '/repo': { mcpServers: { local: { command: 'x' } } } } };
  writeFileSync(join(home, '.claude.json'), JSON.stringify(userClaude, null, 2));
  const userCodex = codexToml ?? 'model = "gpt-6"\n\n[mcp_servers.context7]\ncommand = "npx"\nargs = ["-y", "@upstash/context7-mcp"]\n';
  writeFileSync(join(home, '.codex/config.toml'), userCodex);
  const log = join(dir, 'calls.log');
  const env = { HOME: home, PATH: fakeAgentClis(dir, { claude, codex }), FAKE_CLI_LOG: log };
  const out = { text: '', write(s) { this.text += s; } };
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const claudeConfig = () => JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));
  const codexConfig = () => readFileSync(join(home, '.codex/config.toml'), 'utf8');
  const codexEntryState = () => codexEntry(home, env);
  return { dir, home, env, out, calls, claudeConfig, codexConfig, codexEntryState, userClaude, userCodex };
}

const run = (m, opts = {}) => install({ selfInstall: false, dist, version, home: m.home, env: m.env, out: m.out, ...opts });

test('the header says everything install puts on the machine before it does anything', () => {
  const m = machine();
  run(m);
  assert.ok(m.out.text.startsWith(installHeader({ version })));
  assert.match(m.out.text, /the eminzo-factory and eminzo-product skills and the factory agents for Claude Code/);
  assert.match(m.out.text, /the "eminzo" MCP server \(read-only factory tools\) in Claude Code and Codex/);
  assert.match(m.out.text, /nothing else is changed/);
  assert.match(installHeader({ version, mcp: false, dryRun: true }), /would install[\s\S]*not the "eminzo" MCP server \(--no-mcp\)/);
});

test('install adds only the eminzo entry, through each tool\'s own command, and leaves the rest as it was', () => {
  const m = machine();
  assert.equal(run(m), 0);
  const launcher = launcherPath(m.home);
  assert.deepEqual(m.calls(), [
    ['claude', 'mcp', 'add', '--scope', 'user', 'eminzo', '--', launcher, 'mcp'],
    ['codex', 'mcp', 'add', 'eminzo', '--', launcher, 'mcp'],
  ]);
  const claude = m.claudeConfig();
  assert.deepEqual(claude.mcpServers.eminzo, { type: 'stdio', command: launcher, args: ['mcp'], env: {} });
  const { eminzo, ...othersAfter } = claude.mcpServers;
  assert.deepEqual({ ...claude, mcpServers: othersAfter }, m.userClaude, 'every other key and server is unchanged');
  assert.ok(m.codexConfig().startsWith(m.userCodex), 'the Codex config only gains a table at the end');
  assert.ok(m.codexConfig().includes(`[mcp_servers.eminzo]\ncommand = ${JSON.stringify(launcher)}\nargs = ["mcp"]`));
  assert.ok(m.out.text.includes(`register MCP server "eminzo" in Claude Code: claude mcp add --scope user eminzo -- ${launcher} mcp\n`));
  assert.ok(m.out.text.includes(`register MCP server "eminzo" in Codex: codex mcp add eminzo -- ${launcher} mcp\n`));
  assert.deepEqual(JSON.parse(readFileSync(join(m.home, '.eminzo/install.json'), 'utf8')).mcp, { claude: true, codex: true });
});

test('a second install changes nothing and keeps knowing the entries are eminzo\'s', () => {
  const m = machine();
  run(m);
  const before = [m.claudeConfig(), m.codexConfig()];
  m.out.text = '';
  assert.equal(run(m), 0);
  assert.equal(m.calls().length, 2, 'no new call');
  assert.deepEqual([m.claudeConfig(), m.codexConfig()], before);
  assert.doesNotMatch(m.out.text, /MCP server "eminzo"/);
  assert.deepEqual(JSON.parse(readFileSync(join(m.home, '.eminzo/install.json'), 'utf8')).mcp, { claude: true, codex: true });
});

test('an "eminzo" entry the person set up differently is kept, and uninstall leaves it too', () => {
  const m = machine({
    claudeJson: { mcpServers: { eminzo: { command: 'node', args: ['/my/fork/mcp.js'] } } },
    codexToml: '[mcp_servers.eminzo]\ncommand = "node"\nargs = ["/my/fork/mcp.js"]\n',
  });
  assert.equal(run(m), 0);
  assert.deepEqual(m.calls(), []);
  assert.match(m.out.text, /keep MCP server "eminzo" in Claude Code \(it runs another command; eminzo does not change it\)/);
  assert.match(m.out.text, /keep MCP server "eminzo" in Codex/);
  uninstall({ home: m.home, env: m.env, out: m.out });
  assert.deepEqual(m.calls(), [], 'uninstall does not touch it either');
  assert.equal(m.claudeConfig().mcpServers.eminzo.command, 'node');
});

test('an entry the person added by hand is not removed by uninstall, because install did not add it', () => {
  const m = machine({ claudeJson: { mcpServers: { eminzo: { type: 'stdio', command: 'eminzo', args: ['mcp'] } } } });
  run(m);
  assert.deepEqual(JSON.parse(readFileSync(join(m.home, '.eminzo/install.json'), 'utf8')).mcp, { claude: false, codex: true });
  uninstall({ home: m.home, env: m.env, out: m.out });
  assert.ok(m.claudeConfig().mcpServers.eminzo, 'still there');
  assert.deepEqual(m.calls().at(-1), ['codex', 'mcp', 'remove', 'eminzo']);
});

test('uninstall removes the entries install added and gives back the configs as they were', () => {
  const m = machine();
  run(m);
  m.out.text = '';
  assert.equal(uninstall({ home: m.home, env: m.env, out: m.out }), 0);
  assert.deepEqual(m.calls().slice(2), [['claude', 'mcp', 'remove', '--scope', 'user', 'eminzo'], ['codex', 'mcp', 'remove', 'eminzo']]);
  assert.deepEqual(m.claudeConfig(), m.userClaude);
  assert.equal(m.codexConfig(), m.userCodex);
  assert.match(m.out.text, /^remove MCP server "eminzo" in Claude Code: claude mcp remove --scope user eminzo$/m);
});

test('a missing tool, a failed command, --no-mcp and --dry-run are all visible and never fail the install', () => {
  const missing = machine({ codex: false });
  assert.equal(run(missing), 0);
  assert.match(missing.out.text, /skip MCP server "eminzo" in Codex \(codex is not installed; later run: codex mcp add eminzo -- /);
  assert.equal(codexEntry(missing.home, missing.env), 'absent');

  const failing = machine();
  failing.env.FAKE_CLI_FAIL = 'claude';
  assert.equal(run(failing), 0);
  assert.match(failing.out.text, /warning: could not register MCP server "eminzo" in Claude Code: claude: simulated failure; run it yourself: claude mcp add --scope user eminzo -- /);
  assert.deepEqual(JSON.parse(readFileSync(join(failing.home, '.eminzo/install.json'), 'utf8')).mcp, { claude: false, codex: true });

  const off = machine();
  assert.equal(run(off, { mcp: false }), 0);
  assert.deepEqual(off.calls(), []);
  assert.match(off.out.text, /not the "eminzo" MCP server \(--no-mcp\)/);

  const dry = machine();
  assert.equal(run(dry, { dryRun: true }), 0);
  assert.deepEqual(dry.calls(), []);
  assert.match(dry.out.text, /register MCP server "eminzo" in Claude Code: claude mcp add/);
  assert.equal(existsSync(join(dry.home, '.eminzo/install.json')), false);
});

test('the states are read without writing: absent, ours, other, unknown', () => {
  const m = machine();
  assert.equal(claudeEntry(m.home, m.env), 'absent');
  writeFileSync(join(m.home, '.claude.json'), '{ broken');
  assert.equal(claudeEntry(m.home, m.env), 'unknown');
  assert.deepEqual(planMcp({ home: m.home, env: m.env }).map((p) => [p.tool, p.action]), [['claude', 'unreadable'], ['codex', 'register']]);
  writeFileSync(join(m.home, '.codex/config.toml'), '[mcp_servers."eminzo"]\ncommand = "eminzo" # ours\nargs = ["mcp"]\n[other]\nargs = ["x"]\n');
  assert.equal(codexEntry(m.home, m.env), 'legacy', 'the bare command `eminzo` is the old registration');
  writeFileSync(join(m.home, '.codex/config.toml'), `[mcp_servers.eminzo]\ncommand = ${JSON.stringify(launcherPath(m.home))}\nargs = ["mcp"]\n`);
  assert.equal(codexEntry(m.home, m.env), 'ours');
  assert.equal(codexEntry(m.home, { ...m.env, CODEX_HOME: join(m.dir, 'nowhere') }), 'absent');
  assert.equal(findOnPath('claude', m.env), join(m.dir, 'fakebin', 'claude'));
  assert.equal(findOnPath('claude', { PATH: 'relative/dir' }), null);
  assert.equal(shown('codex', ['/h/.eminzo/bin/eminzo', 'mcp']), 'codex mcp add eminzo -- /h/.eminzo/bin/eminzo mcp');
});

const bare = (m, tool) => (tool === 'claude' ? { type: 'stdio', command: 'eminzo', args: ['mcp'], env: {} } : null);

test('a bare `eminzo` registration that eminzo owns is migrated to the absolute launcher, in the selected runtimes only', () => {
  const m = machine({
    claudeJson: { mcpServers: { eminzo: bare(null, 'claude'), github: { command: 'gh-mcp' } } },
    codexToml: '[mcp_servers.eminzo]\ncommand = "eminzo"\nargs = ["mcp"]\n',
  });
  mkdirSync(join(m.home, '.eminzo'), { recursive: true });
  writeFileSync(join(m.home, '.eminzo/install.json'), JSON.stringify({ version: '0.0.1', files: [], mcp: { claude: true, codex: true } }));
  const launcher = launcherPath(m.home);
  assert.equal(run(m, { runtimes: ['claude'] }), 0);
  assert.deepEqual(m.calls(), [
    ['claude', 'mcp', 'remove', '--scope', 'user', 'eminzo'],
    ['claude', 'mcp', 'add', '--scope', 'user', 'eminzo', '--', launcher, 'mcp'],
  ]);
  assert.equal(m.claudeConfig().mcpServers.eminzo.command, launcher);
  assert.deepEqual(m.claudeConfig().mcpServers.github, { command: 'gh-mcp' });
  assert.match(m.codexConfig(), /command = "eminzo"/, 'Codex was not selected: untouched');
  assert.match(m.out.text, /^migrate MCP server "eminzo" in Claude Code: /m);
  assert.equal(JSON.parse(readFileSync(join(m.home, '.eminzo/install.json'), 'utf8')).mcp.claude, true);
  assert.equal(run(m), 0);
  assert.equal(m.codexEntryState(), 'ours', 'the next run with both runtimes migrates Codex too');
});

test('a bare entry eminzo does not own, and servers it never registered, are left alone', () => {
  const m = machine({
    claudeJson: { mcpServers: { eminzo: bare(null, 'claude'), 'eminzo-web': { type: 'http', url: 'https://example.test/mcp' } }, projects: { '/r': { mcpServers: { eminzo: { type: 'http', url: 'https://example.test/p' } } } } },
    codexToml: '[mcp_servers.eminzo-web]\nurl = "https://example.test/mcp"\n',
  });
  assert.equal(run(m), 0);
  assert.deepEqual(m.calls(), [['codex', 'mcp', 'add', 'eminzo', '--', launcherPath(m.home), 'mcp']], 'only Codex had no entry');
  const after = m.claudeConfig();
  assert.equal(after.mcpServers.eminzo.command, 'eminzo', 'a bare entry that eminzo did not register stays');
  assert.deepEqual(after.mcpServers['eminzo-web'], { type: 'http', url: 'https://example.test/mcp' });
  assert.deepEqual(after.projects['/r'], { mcpServers: { eminzo: { type: 'http', url: 'https://example.test/p' } } });
  assert.match(m.codexConfig(), /\[mcp_servers\.eminzo-web\]\nurl = "https:\/\/example\.test\/mcp"/);
  uninstall({ home: m.home, env: m.env, out: m.out });
  assert.equal(m.claudeConfig().mcpServers.eminzo.command, 'eminzo');
  assert.deepEqual(m.claudeConfig().mcpServers['eminzo-web'], { type: 'http', url: 'https://example.test/mcp' });
});

test('a failed migration says "restored" only when the old entry really went back, and otherwise gives the manual fix', () => {
  const plan = [{ tool: 'claude', label: 'Claude Code', state: 'legacy', path: '/x/claude', command: ['/h/.eminzo/bin/eminzo', 'mcp'], action: 'migrate' }];
  const fake = (results) => { const calls = []; return { calls, run: (_p, args) => { calls.push(args.join(' ')); return results.shift(); } }; };
  const ok = { status: 0 };
  const bad = { status: 1, stderr: 'boom' };
  const restored = fake([ok, bad, ok]);
  const a = { text: '', write(s) { this.text += s; } };
  registerMcp(plan, { previous: { claude: true }, out: a, run: restored.run });
  assert.match(a.text, /the old entry was restored/);
  const lost = fake([ok, bad, bad]);
  const b = { text: '', write(s) { this.text += s; } };
  const owned = registerMcp(plan, { previous: { claude: true }, out: b, run: lost.run });
  assert.doesNotMatch(b.text, /was restored/);
  assert.match(b.text, /could not be put back/);
  assert.match(b.text, /claude mcp add --scope user eminzo -- \/h\/\.eminzo\/bin\/eminzo mcp/);
  assert.equal(owned.claude, false, 'eminzo no longer owns an entry that is gone');
});

test('uninstall goes on to unregister the MCP servers when removing the CLI folders fails', () => {
  const m = machine();
  run(m, { selfInstall: true }); // this test needs the real ~/.eminzo/cli to fail removing
  m.out.text = '';
  const failing = (p, o) => { if (String(p).endsWith('.eminzo/cli')) throw new Error('EBUSY'); return rmSync(p, o); };
  assert.equal(uninstall({ home: m.home, env: m.env, out: m.out, rm: failing }), 0);
  assert.match(m.out.text, /warning: could not remove ~\/\.eminzo\/cli: EBUSY/);
  assert.deepEqual(m.calls().slice(2), [['claude', 'mcp', 'remove', '--scope', 'user', 'eminzo'], ['codex', 'mcp', 'remove', 'eminzo']]);
});
