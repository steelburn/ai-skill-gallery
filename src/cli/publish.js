#!/usr/bin/env node
/**
 * `npm run publish:snapshot` — copy the published subset of an already verified snapshot into a
 * static directory that is committed to git and served by GitHub Pages. No network, no rebuild.
 *
 * `--data <dir>`  snapshot to read (default `data`)
 * `--out <dir>`   static directory to write (default `v1`)
 */

import { resolve } from 'node:path';
import { boolFlag, HELP, parseArgs, stringFlag } from '../lib/args.js';
import { createLogger } from '../lib/logger.js';
import { publishFromSnapshot } from '../publish.js';

const args = process.argv.slice(2);
const { flags } = parseArgs(args, { values: ['data', 'out'] });

if (boolFlag(flags, 'help') || boolFlag(flags, 'h')) {
  console.log(HELP.publish);
  process.exit(0);
}

const log = createLogger({ quiet: boolFlag(flags, 'quiet'), verbose: boolFlag(flags, 'verbose'), json: boolFlag(flags, 'json') });
const dataDir = resolve(stringFlag(flags, 'data', 'data'));
const outDir = resolve(stringFlag(flags, 'out', 'v1'));

try {
  const report = await publishFromSnapshot(dataDir, outDir, { log });
  if (!boolFlag(flags, 'json')) {
    console.log(
      `published ${report.files} file(s), ${(report.bytes / (1024 * 1024)).toFixed(1)} MiB -> ${report.dir}` +
        (report.pruned ? ` (pruned ${report.pruned} stale file(s))` : ''),
    );
  }
} catch (cause) {
  log.error('publish:failed', { message: cause instanceof Error ? cause.message : String(cause) });
  process.exit(1);
}
