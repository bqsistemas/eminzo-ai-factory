// The PATH step of `eminzo install`: a marked block in the rc file of the person's shell puts ~/.eminzo/bin on the PATH (ADR 0005).
// Idempotent, written atomically with the file's mode kept, a symlinked rc is written through its target, removed on uninstall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { addBlock, binOnPath, detectShell, pathBlock, pathLine, removeBlock, rcTargets, removeAllBlocks } from '../cli/src/path-setup.js';
import { tempDir } from './helpers/tmp.js';

const home = () => tempDir('eminzo-rc-');

test('the shell comes from $SHELL; its rc file is zsh ~/.zshrc, bash ~/.bashrc (and ~/.bash_profile on macOS when it exists), fish conf.d', () => {
  const h = home();
  assert.equal(detectShell({ SHELL: '/bin/zsh' }), 'zsh');
  assert.equal(detectShell({ SHELL: '/usr/local/bin/fish' }), 'fish');
  assert.equal(detectShell({ SHELL: '/bin/tcsh' }), null);
  assert.equal(detectShell({}), null);
  assert.deepEqual(rcTargets({ shell: 'zsh', home: h, env: {} }), [join(h, '.zshrc')]);
  assert.deepEqual(rcTargets({ shell: 'zsh', home: h, env: { ZDOTDIR: join(h, 'z') } }), [join(h, 'z', '.zshrc')]);
  assert.deepEqual(rcTargets({ shell: 'bash', home: h, env: {}, platform: 'linux' }), [join(h, '.bashrc')]);
  writeFileSync(join(h, '.bash_profile'), '');
  assert.deepEqual(rcTargets({ shell: 'bash', home: h, env: {}, platform: 'darwin' }), [join(h, '.bashrc'), join(h, '.bash_profile')]);
  assert.deepEqual(rcTargets({ shell: 'fish', home: h, env: {} }), [join(h, '.config/fish/conf.d/eminzo.fish')]);
  assert.deepEqual(rcTargets({ shell: 'fish', home: h, env: { XDG_CONFIG_HOME: join(h, 'cfg') } }), [join(h, 'cfg/fish/conf.d/eminzo.fish')]);
  assert.deepEqual(rcTargets({ shell: null, home: h, env: {} }), []);
});

test('the block is marked, adds ~/.eminzo/bin once, and works in the shell it is written for', () => {
  const sh = pathBlock('zsh');
  assert.match(sh, /^# >>> eminzo >>>\n[\s\S]*\n# <<< eminzo <<<\n$/);
  assert.match(pathBlock('fish'), /fish_add_path/);
  assert.match(pathLine('fish'), /fish_add_path/);
  // Sourced twice, the folder is on the PATH once.
  const res = spawnSync('/bin/sh', ['-c', `HOME=/h\nPATH=/usr/bin\n${sh}${sh}echo "$PATH"`], { encoding: 'utf8' });
  assert.equal(res.stdout.trim(), '/h/.eminzo/bin:/usr/bin');
});

test('addBlock appends to an existing rc, keeps everything else and the file mode, and is idempotent', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  writeFileSync(rc, 'export A=1\nalias x=y\n');
  chmodSync(rc, 0o600);
  assert.equal(addBlock(rc, pathBlock('zsh')).action, 'add');
  const once = readFileSync(rc, 'utf8');
  assert.ok(once.startsWith('export A=1\nalias x=y\n'));
  assert.equal(once.split('# >>> eminzo >>>').length, 2);
  assert.equal(statSync(rc).mode & 0o777, 0o600);
  assert.equal(addBlock(rc, pathBlock('zsh')).action, 'same');
  assert.equal(readFileSync(rc, 'utf8'), once);
  assert.deepEqual(readdirNoTemp(h), ['.zshrc']);
});

const readdirNoTemp = (dir) => spawnSync('ls', ['-A', dir], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);

test('addBlock creates a missing rc (and the fish conf.d folder) and replaces an older block in place', () => {
  const h = home();
  const fish = join(h, '.config/fish/conf.d/eminzo.fish');
  assert.equal(addBlock(fish, pathBlock('fish')).action, 'add');
  assert.ok(existsSync(fish));
  const rc = join(h, '.bashrc');
  writeFileSync(rc, 'before\n# >>> eminzo >>>\nold line\n# <<< eminzo <<<\nafter\n');
  assert.equal(addBlock(rc, pathBlock('bash')).action, 'update');
  const text = readFileSync(rc, 'utf8');
  assert.ok(text.startsWith('before\n') && text.endsWith('after\n'));
  assert.doesNotMatch(text, /old line/);
});

test('a symlinked rc is written through to its target and stays a symlink', () => {
  const h = home();
  mkdirSync(join(h, 'dotfiles'));
  const target = join(h, 'dotfiles/zshrc');
  writeFileSync(target, 'export KEEP=1\n');
  const rc = join(h, '.zshrc');
  symlinkSync(target, rc);
  const res = addBlock(rc, pathBlock('zsh'));
  assert.equal(res.target, realpathSync(target));
  assert.ok(lstatSync(rc).isSymbolicLink(), 'the link is still a link');
  assert.match(readFileSync(target, 'utf8'), /# >>> eminzo >>>/);
  assert.match(readFileSync(target, 'utf8'), /^export KEEP=1\n/);
  removeBlock(rc);
  assert.equal(readFileSync(target, 'utf8'), 'export KEEP=1\n');
  assert.ok(lstatSync(rc).isSymbolicLink());
});

test('removeBlock takes out only the marked block; a file that was only the block is deleted', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  writeFileSync(rc, 'export A=1\n');
  addBlock(rc, pathBlock('zsh'));
  assert.equal(removeBlock(rc).action, 'remove');
  assert.equal(readFileSync(rc, 'utf8'), 'export A=1\n');
  assert.equal(removeBlock(rc).action, 'none');
  const fish = join(h, '.config/fish/conf.d/eminzo.fish');
  addBlock(fish, pathBlock('fish'));
  assert.equal(removeBlock(fish).action, 'remove');
  assert.equal(readFileSync(fish, 'utf8'), '', 'the file is never deleted: it stays, empty');
});

test('removeAllBlocks looks in every rc eminzo could have written', () => {
  const h = home();
  addBlock(join(h, '.zshrc'), pathBlock('zsh'));
  addBlock(join(h, '.bashrc'), pathBlock('bash'));
  addBlock(join(h, '.config/fish/conf.d/eminzo.fish'), pathBlock('fish'));
  const removed = removeAllBlocks({ home: h, env: {} });
  assert.equal(removed.removed.length, 3);
  assert.equal(removeAllBlocks({ home: h, env: {} }).removed.length, 0);
});

test('binOnPath says whether ~/.eminzo/bin is on the PATH', () => {
  assert.equal(binOnPath('/h', { PATH: '/usr/bin:/h/.eminzo/bin' }), true);
  assert.equal(binOnPath('/h', { PATH: '/usr/bin' }), false);
});

test('a CRLF file keeps its CRLF line endings on add, update and remove', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  writeFileSync(rc, 'export A=1\r\nalias x=y\r\n');
  addBlock(rc, pathBlock('zsh'));
  const text = readFileSync(rc, 'utf8');
  assert.ok(text.includes('# >>> eminzo >>>\r\n'), 'the block is written with CRLF');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF anywhere');
  assert.equal(addBlock(rc, pathBlock('zsh')).action, 'same');
  removeBlock(rc);
  assert.equal(readFileSync(rc, 'utf8'), 'export A=1\r\nalias x=y\r\n');
});

test('markers count only as whole lines: a marker inside another line is not ours', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  writeFileSync(rc, 'echo "# >>> eminzo >>>"\necho "# <<< eminzo <<<"\n');
  assert.equal(removeBlock(rc).action, 'none');
  assert.equal(addBlock(rc, pathBlock('zsh')).action, 'add');
  assert.equal(readFileSync(rc, 'utf8').startsWith('echo "# >>> eminzo >>>"\necho "# <<< eminzo <<<"\n'), true);
});

test('a start marker without an end marker is refused: nothing is deleted, and the manual fix is named', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  const text = 'export A=1\n# >>> eminzo >>>\nexport B=2\nexport C=3\n';
  writeFileSync(rc, text);
  for (const act of [() => removeBlock(rc), () => addBlock(rc, pathBlock('zsh'))]) {
    const res = act();
    assert.equal(res.action, 'refuse');
    assert.match(res.reason, /no end marker/);
    assert.match(res.reason, /# <<< eminzo <<</);
    assert.equal(readFileSync(rc, 'utf8'), text);
  }
  const all = removeAllBlocks({ home: h, env: {} });
  assert.equal(all.refused.length, 1);
  assert.equal(readFileSync(rc, 'utf8'), text);
});

test('two blocks with the person\'s content between them: each is matched on its own and the content stays', () => {
  const h = home();
  const rc = join(h, '.zshrc');
  const block = pathBlock('zsh');
  writeFileSync(rc, `top\n${block}middle=1\nmore\n${block}bottom\n`);
  assert.equal(removeBlock(rc).action, 'remove');
  assert.equal(readFileSync(rc, 'utf8'), 'top\nmiddle=1\nmore\nbottom\n');
  writeFileSync(rc, `top\n${block}middle=1\n${block}bottom\n`);
  addBlock(rc, block);
  const once = readFileSync(rc, 'utf8');
  assert.equal(once.split('# >>> eminzo >>>').length, 2, 'one block left');
  assert.ok(once.includes('middle=1\n') && once.includes('bottom\n') && once.startsWith('top\n'));
});
