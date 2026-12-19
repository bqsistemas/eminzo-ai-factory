// A fake managed CodeGraph for tests: a temp home with ~/.eminzo/tools/codegraph/<version>/ (script + install record + the
// `current.json` pointer `eminzo install` writes). The script records argv, the script path, cwd and env; `init` makes the db
// first (so a failing or hanging init leaves a half index); FAKE_MODE=fail|hang breaks it;
// FAKE_STDOUT, FAKE_BYTES (that many x) and FAKE_EXIT, FAKE_SLEEP (stay alive that many ms) and FAKE_GRANDCHILD (a file that gets the pid of a sleeping grandchild) shape what a query prints and its exit code.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.js';

export const VERSION = '1.6.7';
const FAKE = (log) => `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), script: process.argv[1], execPath: process.execPath, cwd: process.cwd(), env: process.env }) + '\\n');
const mode = process.env.FAKE_MODE;
const [cmd, target] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
if (cmd === 'init') { fs.mkdirSync(path.join(target, '.codegraph'), { recursive: true }); fs.writeFileSync(path.join(target, '.codegraph/codegraph.db'), 'db'); }
if (process.env.FAKE_STDOUT) process.stdout.write(process.env.FAKE_STDOUT);
if (process.env.FAKE_BYTES) process.stdout.write('x'.repeat(Number(process.env.FAKE_BYTES)));
if (process.env.FAKE_GRANDCHILD) {
  const gc = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.FAKE_GRANDCHILD, String(gc.pid));
}
if (process.env.FAKE_SLEEP) setTimeout(() => {}, Number(process.env.FAKE_SLEEP));
if (process.env.FAKE_EXIT) process.exit(Number(process.env.FAKE_EXIT));
if (mode === 'hang') setTimeout(() => {}, 60000);
else if (mode === 'fail') { process.stderr.write('boom'); process.exit(3); }
`;

/**
 * A temp home with a managed codegraph, and the log it writes. `pointer: false` leaves out current.json; `link` makes
 * node_modules/.bin/codegraph a symlink to the real script, like npm does; `version` installs another folder.
 */
export function installed({ record = true, sha, pointer = true, link = false, version = VERSION } = {}) {
  const home = tempDir('ci-home-');
  const log = join(home, 'calls.log');
  const parent = join(home, '.eminzo/tools/codegraph');
  const dir = join(parent, version);
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  const bin = join(dir, 'node_modules/.bin/codegraph');
  let real = bin;
  if (link) {
    mkdirSync(join(dir, 'node_modules/pkg'), { recursive: true });
    real = join(dir, 'node_modules/pkg/shim.js');
    writeFileSync(real, FAKE(log));
    symlinkSync('../pkg/shim.js', bin);
  } else {
    writeFileSync(bin, FAKE(log));
  }
  chmodSync(real, 0o755);
  if (record) {
    const entrySha256 = sha ?? createHash('sha256').update(readFileSync(real)).digest('hex');
    writeFileSync(join(dir, '.eminzo-tool.json'), JSON.stringify({ name: 'codegraph', version, entrySha256 }));
  }
  if (pointer) writeFileSync(join(parent, 'current.json'), JSON.stringify({ version }));
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { home, bin, real, calls, parent };
}
