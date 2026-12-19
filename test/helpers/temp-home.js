// A throwaway HOME for the engine commands the harnesses spawn. The engine reads ~/.eminzo/config.json (the code_index and memory
// switches), so a child that inherits the real HOME takes this machine's choices into the test. `tempHomeEnv(dir)` makes an empty
// home folder under the test's own temp folder and returns the variables that point at it (HOME on POSIX, USERPROFILE on Windows).
import { mkdirSync } from 'node:fs';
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
