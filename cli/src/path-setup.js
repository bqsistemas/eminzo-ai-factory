// Putting ~/.eminzo/bin on the PATH: a marked block in the rc file of the person's shell (ADR 0005). The block is idempotent
// at both levels (writing it twice leaves one, sourcing it twice leaves the folder once on the PATH), the write is atomic and
// keeps the file's mode, and a symlinked rc is written through its target so the link stays a link.
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';

import { writeAtomic } from './fs-atomic.js';
import { binDir } from './launcher.js';

export const BLOCK_START = '# >>> eminzo >>>';
export const BLOCK_END = '# <<< eminzo <<<';

/** zsh, bash, fish, or null when $SHELL is something else (then eminzo only prints the line). */
export function detectShell(env = process.env) {
  const name = basename(String(env.SHELL ?? ''));
  return ['zsh', 'bash', 'fish'].includes(name) ? name : null;
}

const fishFile = (home, env) => join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fish', 'conf.d', 'eminzo.fish');

/** The rc files to change for a shell: zsh ~/.zshrc, bash ~/.bashrc (and ~/.bash_profile on macOS when it exists), fish conf.d. */
export function rcTargets({ shell, home, env = process.env, platform = process.platform }) {
  if (shell === 'zsh') return [join(env.ZDOTDIR || home, '.zshrc')];
  if (shell === 'bash') return [join(home, '.bashrc'), ...(platform === 'darwin' && existsSync(join(home, '.bash_profile')) ? [join(home, '.bash_profile')] : [])];
  if (shell === 'fish') return [fishFile(home, env)];
  return [];
}

/** Every file a block could be in, for uninstall. */
export const allTargets = ({ home, env = process.env }) => [...new Set(['zsh', 'bash', 'fish'].flatMap((shell) => rcTargets({ shell, home, env, platform: 'darwin' })).concat(join(home, '.zshrc'), join(home, '.bash_profile')))];

/** The line a person adds by hand. */
export const pathLine = (shell) => (shell === 'fish' ? 'fish_add_path -g "$HOME/.eminzo/bin"' : 'export PATH="$HOME/.eminzo/bin:$PATH"');

/** The marked block for a shell (ends with a newline). */
export function pathBlock(shell) {
  const body = shell === 'fish'
    ? ['if not contains -- "$HOME/.eminzo/bin" $PATH', `  ${pathLine('fish')}`, 'end']
    : ['case ":$PATH:" in', '  *":$HOME/.eminzo/bin:"*) ;;', `  *) ${pathLine(shell)} ;;`, 'esac'];
  return `${[BLOCK_START, ...body, BLOCK_END].join('\n')}\n`;
}

/** Whether ~/.eminzo/bin is on this PATH. */
export const binOnPath = (home, env = process.env) => String(env.PATH ?? '').split(delimiter).includes(binDir(home));

const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
const target = (file) => { try { return lstatSync(file).isSymbolicLink() ? realpathSync(file) : file; } catch { return file; } };

/**
 * The marked blocks of a text, each matched on its own and only by whole lines (a marker inside another line is not ours):
 * `{ blocks: [{ from, to }], refuse }`. A start marker without an end marker (or another start before it) is `refuse`: nothing
 * may be cut, because the end of what is ours is unknown.
 */
function locate(text, file) {
  const start = /^# >>> eminzo >>>[ \t]*\r?$/gm;
  const end = /^# <<< eminzo <<<[ \t]*\r?$/gm;
  const blocks = [];
  for (let s = start.exec(text); s; s = start.exec(text)) {
    end.lastIndex = s.index + s[0].length;
    const e = end.exec(text);
    const nextStart = start.exec(text);
    start.lastIndex = s.index + s[0].length;
    if (!e || (nextStart && nextStart.index < e.index)) {
      return { blocks, refuse: `the eminzo block in ${file} has no end marker; delete the line "${BLOCK_START}" and the lines of ours after it by hand (or add the line "${BLOCK_END}" after them), then run this again` };
    }
    let to = e.index + e[0].length;
    if (text[to] === '\n') to += 1;
    blocks.push({ from: s.index, to });
    start.lastIndex = to;
  }
  return { blocks, refuse: null };
}

/** `text` without the given blocks, and without the blank line install put in front of one. */
function cut(text, blocks) {
  let out = text;
  for (const { from, to } of [...blocks].reverse()) {
    let f = from;
    const blank = out.slice(0, f).match(/(\r?\n)(\r?\n)$/);
    if (blank && f > 0) f -= blank[2].length;
    out = out.slice(0, f) + out.slice(to);
  }
  return out;
}

/** Adds or refreshes the block, keeping the file's line endings. @returns {{ action: 'add'|'update'|'same'|'refuse', target: string, reason?: string }} */
export function addBlock(file, block) {
  const real = target(file);
  const text = read(real);
  if (text === null) { writeAtomic(real, block); return { action: 'add', target: real }; }
  const { blocks, refuse } = locate(text, real);
  if (refuse) return { action: 'refuse', target: real, reason: refuse };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const mine = block.replace(/\r?\n/g, eol);
  if (blocks.length) {
    const [first, ...rest] = blocks;
    const next = cut(`${text.slice(0, first.from)}${mine}${text.slice(first.to)}`, rest.map((b) => ({ from: b.from - first.to + first.from + mine.length, to: b.to - first.to + first.from + mine.length })));
    if (next === text) return { action: 'same', target: real };
    writeAtomic(real, next);
    return { action: 'update', target: real };
  }
  writeAtomic(real, `${text}${text && !text.endsWith('\n') ? eol : ''}${text ? eol : ''}${mine}`);
  return { action: 'add', target: real };
}

/** The rc files a block could be in for each shell (zsh with ZDOTDIR, bash, fish), the person's own shell first. */
function candidates({ home, env, platform }) {
  const mine = detectShell(env);
  const order = [mine, ...['zsh', 'bash', 'fish'].filter((s) => s !== mine)].filter(Boolean);
  return order.flatMap((shell) => rcTargets({ shell, home, env, platform }).map((file) => ({ shell, file })));
}

/**
 * The first rc file that holds our complete marked block, as `{ shell, file }`, or null. Used to tell "never added to the PATH"
 * from "added, but this terminal started before it".
 */
export function blockInRc({ home, env = process.env, platform = process.platform }) {
  for (const { shell, file } of candidates({ home, env, platform })) {
    const text = read(target(file));
    if (text === null) continue;
    const { blocks, refuse } = locate(text, file);
    if (!refuse && blocks.length) return { shell, file };
  }
  return null;
}

/** Removes the block(s). The file is never deleted: one that held only our block is left empty. @returns {{ action: 'remove'|'none'|'refuse', target: string, reason?: string }} */
export function removeBlock(file) {
  const real = target(file);
  const text = read(real);
  if (text === null) return { action: 'none', target: real };
  const { blocks, refuse } = locate(text, real);
  if (refuse) return { action: 'refuse', target: real, reason: refuse };
  if (!blocks.length) return { action: 'none', target: real };
  writeAtomic(real, cut(text, blocks));
  return { action: 'remove', target: real };
}

/** Removes the block from every rc eminzo could have written. @returns {{ removed: string[], refused: { file: string, reason: string }[] }} */
export function removeAllBlocks({ home, env = process.env, dryRun = false }) {
  const removed = [];
  const refused = [];
  for (const file of allTargets({ home, env })) {
    const text = read(target(file));
    if (text === null) continue;
    const { blocks, refuse } = locate(text, file);
    if (refuse) { refused.push({ file, reason: refuse }); continue; }
    if (!blocks.length) continue;
    if (!dryRun) removeBlock(file);
    removed.push(file);
  }
  return { removed, refused };
}
