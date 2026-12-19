// Putting ~/.eminzo/bin on the PATH: a marked block in the rc file of the person's shell (ADR 0005). The block is idempotent
// at both levels (writing it twice leaves one, sourcing it twice leaves the folder once on the PATH), the write is atomic and
// keeps the file's mode, and a symlinked rc is written through its target so the link stays a link.
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs';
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
const BLOCK = new RegExp(`\\n?${BLOCK_START}\\n[\\s\\S]*?${BLOCK_END}\\n?`);

/** Adds or refreshes the block. @returns {{ action: 'add'|'update'|'same', target: string }} */
export function addBlock(file, block) {
  const real = target(file);
  const text = read(real);
  if (text === null) { writeAtomic(real, block); return { action: 'add', target: real }; }
  if (BLOCK.test(text)) {
    const lead = text.match(BLOCK)[0].startsWith('\n') ? '\n' : '';
    const next = text.replace(BLOCK, `${lead}${block}`);
    if (next === text) return { action: 'same', target: real };
    writeAtomic(real, next);
    return { action: 'update', target: real };
  }
  writeAtomic(real, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${block}`);
  return { action: 'add', target: real };
}

/** Removes the block. A file that held nothing else is deleted. @returns {{ action: 'remove'|'none', target: string }} */
export function removeBlock(file) {
  const real = target(file);
  const text = read(real);
  if (text === null || !BLOCK.test(text)) return { action: 'none', target: real };
  const next = text.replace(BLOCK, '');
  if (next.trim() === '') rmSync(real, { force: true });
  else writeAtomic(real, next);
  return { action: 'remove', target: real };
}

/** Removes the block from every rc eminzo could have written. @returns {string[]} the files changed */
export function removeAllBlocks({ home, env = process.env, dryRun = false }) {
  const changed = [];
  for (const file of allTargets({ home, env })) {
    const text = read(target(file));
    if (text === null || !BLOCK.test(text)) continue;
    if (!dryRun) removeBlock(file);
    changed.push(file);
  }
  return changed;
}
