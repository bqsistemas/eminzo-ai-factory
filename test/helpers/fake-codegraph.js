// A fake managed CodeGraph for tests: a temp home with ~/.eminzo/tools/codegraph/<version>/ (script + install record).
// The script records argv, cwd and env; `init` makes the db; FAKE_MODE=fail|hang breaks it.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp.js';

export const VERSION = '1.6.7';
// A fake codegraph: records argv, cwd and the env it was given; `init` makes the db; FAKE_MODE=fail|hang breaks it.
const FAKE = (log) => `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env: process.env }) + '\\n');
const mode = process.env.FAKE_MODE;
if (mode === 'hang') setTimeout(() => {}, 60000);
else if (mode === 'fail') { process.stderr.write('boom'); process.exit(3); }
else {
  const [cmd, target] = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  if (cmd === 'init') { fs.mkdirSync(path.join(target, '.codegraph'), { recursive: true }); fs.writeFileSync(path.join(target, '.codegraph/codegraph.db'), 'db'); }
}
`;

/** A temp home with a managed codegraph (fake binary + install record), and the log it writes. */
export function installed({ record = true, sha } = {}) {
  const home = tempDir('ci-home-');
  const log = join(home, 'calls.log');
  const dir = join(home, '.eminzo/tools/codegraph', VERSION);
  mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
  const bin = join(dir, 'node_modules/.bin/codegraph');
  writeFileSync(bin, FAKE(log));
  chmodSync(bin, 0o755);
  if (record) {
    const entrySha256 = sha ?? createHash('sha256').update(readFileSync(bin)).digest('hex');
    writeFileSync(join(dir, '.eminzo-tool.json'), JSON.stringify({ name: 'codegraph', version: VERSION, entrySha256 }));
  }
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { home, bin, calls };
}

