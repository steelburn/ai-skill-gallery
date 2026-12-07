#!/usr/bin/env node
/** `npm run serve` — serve the built snapshot. Read-only, no upstream access. */

import { resolve } from 'node:path';
import { boolFlag, HELP, numberFlag, parseArgs, stringFlag } from '../lib/args.js';
import { createLogger } from '../lib/logger.js';
import { createGalleryServer } from '../server.js';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.help) {
  process.stdout.write(HELP.serve);
  process.exit(0);
}

const log = createLogger({ quiet: boolFlag(flags.quiet), verbose: boolFlag(flags.verbose) });
const server = await createGalleryServer({
  dataDir: resolve(stringFlag(flags, 'data', 'data')),
  log,
  refreshMs: numberFlag(flags, 'refresh', 15_000),
});

if (!server.snapshot) {
  log.warn('no snapshot in the data directory', { hint: 'run "npm run refresh" first' });
}

const url = await server.listen(numberFlag(flags, 'port', 8787), stringFlag(flags, 'host', '127.0.0.1'));
log.out(`gallery served from ${server.dataDir} at ${url}`);

for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM'])) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
