// `eminzo capabilities`: shows the three switches (Clarify, Code index with CodeGraph, Memory with Engram) with their state, whether
// the tool behind each is installed and which layer set the value, and turns them on or off. The layers are read by the engine's own
// resolver (factory/lib/capabilities.js, the one `eminzo job capabilities` uses), so both always agree.
//   eminzo capabilities [--json]
//   eminzo capabilities on|off <clarify|codegraph|engram ...> [--repo] [--json]
// `on` for a tool that is not installed changes nothing and prints the install command: a toggle must never start a download of
// hundreds of MB by surprise, and `eminzo install --with <tool>` already installs and turns it on in one step.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SWITCHES, SWITCH_NAMES, homeConfigPath, writeSwitchesTo } from './capabilities.js';
import { CliError, VERSION, repoRoot } from './paths.js';
import { loadManifest, toolStatus as realToolStatus } from './tools.js';
import { box, clean, padEnd, visible } from './tui/render.js';
import { makeTheme } from './tui/theme.js';

async function engineModule(name) {
  const candidates = [`../../factory/lib/${name}`, `../dist/factory/lib/${name}`].map((p) => new URL(p, import.meta.url));
  const found = candidates.find((u) => existsSync(u));
  if (!found) throw new Error(`the engine's ${name} module is missing; looked for ${candidates.map((u) => fileURLToPath(u)).join(' and ')}`);
  return import(found);
}

const { readCapabilities } = await engineModule('capabilities.js');

/** `home`/`team`/`local` as a person reads them. */
export const LAYER_NAMES = Object.freeze({ default: 'default', home: 'machine', team: 'repo', local: 'repo' });
const ALIASES = { code_index: 'codegraph', memory: 'engram' };

/**
 * The state of the three switches, read through the engine's resolver.
 * @returns {Promise<{ name: string, key: string, label: string, enabled: boolean, installed: boolean | null, version: string | null, source: string, layer: string }[]>}
 */
export function capabilityRows({ home, env, root = null, toolStatus = realToolStatus, manifest = null }) {
  let caps;
  try { caps = readCapabilities({ root, env: { ...env, HOME: home } }); } catch (err) { throw Object.assign(new CliError(String(err?.message ?? err)), { reason: 'invalid-config' }); }
  const tools = manifest ?? loadManifest();
  return SWITCH_NAMES.map((name) => {
    const { key, label, tool } = SWITCHES[name];
    let installed = null; let version = null;
    if (tool) {
      try { const s = toolStatus(tool, { home, manifest: tools }); installed = s.installed && s.ok; version = installed ? s.version : null; } catch { installed = false; }
    }
    const source = caps[key].sources.enabled;
    return { name, key, label, enabled: caps[key].enabled === true, installed, version, source, layer: LAYER_NAMES[source] };
  });
}

/** The exact command that flips one switch. */
export const changeCommand = (row) => `eminzo capabilities ${row.enabled ? 'off' : 'on'} ${row.name}`;

const installedText = (row) => (row.installed === null ? '-' : row.installed ? `installed v${row.version}` : 'not installed');

/** The table, in the identity of `eminzo doctor` and `eminzo status`. */
export function renderCapabilities(rows, { cols = 80, color = false, truecolor = false, notes = [] } = {}) {
  const th = makeTheme({ color, truecolor });
  const width = Math.max(50, Math.min(cols, 100));
  const head = `${th.brand(th.bold('eminzo'))} ${th.muted('/')} capabilities`;
  const ver = th.muted(`v${clean(VERSION)}`);
  const lines = [head + ' '.repeat(Math.max(1, width - visible(head) - visible(ver))) + ver, th.border('─'.repeat(width)), ''];
  const body = rows.map((r) => {
    const glyph = r.enabled ? th.ok('✓') : th.muted('·');
    return `${glyph} ${padEnd(th.bold(r.label), 24)}${padEnd(r.enabled ? th.ok('on') : th.muted('off'), 5)}${padEnd(r.installed === false ? th.warn(installedText(r)) : th.muted(installedText(r)), 22)}${th.muted(r.layer)}`;
  });
  lines.push(...box('Capabilities', body, width, th), '');
  lines.push(th.muted('Change one:'), ...rows.map((r) => `  ${th.brand(changeCommand(r))}`));
  lines.push('', th.muted('Add --repo to change only this repository (factory/config.local.json) instead of this machine (~/.eminzo/config.json).'));
  if (notes.length) lines.push('', ...notes.map((n) => th.warn(n)));
  return lines.join('\n');
}

/** @returns {{ verb: 'list' | 'on' | 'off', names: string[], repo: boolean, json: boolean }} */
function parse(args) {
  const flags = args.filter((a) => a.startsWith('-'));
  const bad = flags.find((f) => !['--json', '--repo'].includes(f));
  if (bad) throw new CliError(`unknown option: ${bad} (accepted: --repo, --json)`, 2);
  const rest = args.filter((a) => !a.startsWith('-'));
  const json = flags.includes('--json'); const repo = flags.includes('--repo');
  if (!rest.length) return { verb: 'list', names: [], repo, json };
  const [verb, ...given] = rest;
  if (verb !== 'on' && verb !== 'off') throw new CliError(`usage: eminzo capabilities [on|off <${SWITCH_NAMES.join('|')}> ...] [--repo] [--json] (got "${verb}")`, 2);
  if (!given.length) throw new CliError(`eminzo capabilities ${verb} needs at least one of: ${SWITCH_NAMES.join(', ')}`, 2);
  const names = [...new Set(given.map((n) => ALIASES[n] ?? n))];
  const unknown = names.find((n) => !SWITCH_NAMES.includes(n));
  if (unknown) throw new CliError(`unknown capability "${unknown}" (accepted: ${SWITCH_NAMES.join(', ')})`, 2);
  return { verb, names, repo, json };
}

/** @returns {Promise<number>} exit status */
export async function capabilitiesCommand({ args, home, env, cwd, out = process.stdout, err = process.stderr, toolStatus = realToolStatus }) {
  const json = args.includes('--json');
  // With --json every failure is one JSON object on stdout; the exit status is the same as in text mode.
  const fail = (message, status, code) => {
    if (json) out.write(`${JSON.stringify({ ok: false, error: message, code })}\n`);
    else err.write(`error: ${message}\n`);
    return status;
  };
  try {
    const { verb, names, repo } = parse(args);
    const root = repoRoot(cwd, env);
    const local = root && existsSync(join(root, 'factory', 'config.json')) ? root : null;
    const show = (rows, notes = []) => {
      if (json) return;
      out.write(`${renderCapabilities(rows, { cols: out.columns ?? 80, color: Boolean(out.isTTY) && !env.NO_COLOR, truecolor: /truecolor|24bit/i.test(env.COLORTERM ?? ''), notes })}\n`);
    };
    const rows = capabilityRows({ home, env, root: local, toolStatus });
    if (verb === 'list') {
      if (json) out.write(`${JSON.stringify({ capabilities: rows })}\n`);
      else show(rows);
      return 0;
    }
    if (repo && !local) return fail('--repo needs a repository with eminzo enabled (a factory/config.json): run it inside one', 1, 'no-repo');
    if (verb === 'on') {
      const missing = names.filter((n) => SWITCHES[n].tool && rows.find((r) => r.name === n).installed !== true);
      if (missing.length) {
        return fail(missing.map((n) => `${n} is not installed, so nothing was changed. Install it and turn it on in one step: eminzo install --with ${n}`).join('\n'), 1, 'not-installed');
      }
    }
    const file = repo ? join(local, 'factory', 'config.local.json') : homeConfigPath(home);
    const res = writeSwitchesTo(file, Object.fromEntries(names.map((n) => [SWITCHES[n].key, verb === 'on'])));
    if (res.action === 'refuse') return fail(res.reason, 1, 'invalid-config');
    const after = capabilityRows({ home, env, root: local, toolStatus });
    const notes = names.flatMap((n) => {
      const row = after.find((r) => r.name === n);
      return row.enabled !== (verb === 'on') && row.layer === 'repo' ? [`this repository sets ${n}, which wins here: ${row.enabled ? 'on' : 'off'} (change it with --repo)`] : [];
    });
    if (json) out.write(`${JSON.stringify({ ok: true, changed: names, file, capabilities: after, notes })}\n`);
    else {
      out.write(`${res.action === 'same' ? 'already' : verb === 'on' ? 'turned on' : 'turned off'}: ${names.join(', ')} (${file.replace(`${home}/`, '~/')})\n`);
      show(after, notes);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    return fail(e.message, e.code, e.reason ?? (e.code === 2 ? 'usage' : 'error'));
  }
}
