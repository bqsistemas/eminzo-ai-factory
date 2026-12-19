#!/usr/bin/env node
// The eminzo command with the standalone self-install turned off, for tests that spawn the CLI into a temp HOME and do not cover the copy.
// Same as cli/bin/eminzo.js, except it passes main the `selfInstall: false` option (the seam; there is no environment variable for it).
import { main } from '../../cli/src/main.js';

process.exitCode = await main(process.argv.slice(2), { selfInstall: false });
