// The worker of `base` by hand (factory/lib/base.js starts it). It runs the same synchronous checkBase as everyone else and
// reports on fd 3, one JSON object per line: {step, ...} for each step, then {step:'result', result} or {step:'error', message}.
// The parent draws the progress and handles the signals, because this process is blocked in spawnSync while a step runs.
// It writes nothing on stdout.
import { writeSync } from 'node:fs';

import { checkBase } from './base.js';
import { factoryRoot, isMain, loadConfig } from './util.js';

const REPORT_FD = 3;

/** Writes one line on fd 3, synchronously (the event loop is blocked while a step runs). A progress line may be lost; the result is retried. */
function send(object, { must = false } = {}) {
  const data = Buffer.from(`${JSON.stringify(object)}\n`);
  let at = 0;
  for (let tries = 0; at < data.length && tries < (must ? 2000 : 1); tries += 1) {
    try {
      at += writeSync(REPORT_FD, data, at);
    } catch (err) {
      if (err.code !== 'EAGAIN') return;
    }
  }
}

function main() {
  try {
    const root = factoryRoot();
    const config = loadConfig(root);
    const result = checkBase(root, { byHand: true, config, progress: (event) => send(event) });
    send({ step: 'result', result }, { must: true });
  } catch (err) {
    send({ step: 'error', message: String(err?.message ?? err) }, { must: true });
  }
}

if (isMain(import.meta.url)) main();
