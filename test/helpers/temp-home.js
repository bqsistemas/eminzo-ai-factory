// A throwaway HOME for the engine commands the harnesses spawn. The engine reads ~/.eminzo/config.json (the code_index and memory
// switches), so a child that inherits the real HOME takes this machine's choices into the test. `tempHomeEnv(dir)` makes an empty
// home folder under the test's own temp folder and returns the variables that point at it (HOME on POSIX, USERPROFILE on Windows).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { tempDir } from './tmp.js';

export function tempHomeEnv(dir) {
  const home = join(dir, 'home-isolated');
  mkdirSync(home, { recursive: true });
  return { HOME: home, USERPROFILE: home };
}

// Each call makes a fresh HOME: hoist it into a const when a test needs HOME state (a config file) across several spawns.
/** `tempHomeEnv` for a test that has no temp folder of its own: it makes one (removed when the process exits). */
export const isolatedHomeEnv = () => tempHomeEnv(tempDir('eminzo-home-'));

/**
 * A throwaway HOME whose ~/.eminzo/config.json is `config` (prices, codex_prices ...). Prices are general (engine defaults plus this
 * file), never the repository's factory/config.json, so a test that needs synthetic rates puts them here. Rewrite the file with
 * `writeHomeConfig(env, config)` to change them between spawns.
 */
export function homeConfigEnv(config, dir = tempDir('eminzo-home-')) {
  const env = tempHomeEnv(dir);
  writeHomeConfig(env, config);
  return env;
}

export function writeHomeConfig(env, config) {
  mkdirSync(join(env.HOME, '.eminzo'), { recursive: true });
  writeFileSync(join(env.HOME, '.eminzo', 'config.json'), JSON.stringify(config));
}
