#!/usr/bin/env node
/**
 * `npm run build` — harvest cache -> `data/` snapshot. No network access.
 */

import { resolve } from 'node:path';
import { boolFlag, HELP, listFlag, numberFlag, parseArgs, stringFlag } from '../lib/args.js';
import { createLogger } from '../lib/logger.js';
import { buildSnapshot } from '../catalog.js';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.help) {
  process.stdout.write(HELP.build);
  process.exit(0);
}

const log = createLogger({ quiet: boolFlag(flags.quiet), verbose: boolFlag(flags.verbose), json: boolFlag(flags.json) });

const { manifest, report } = await buildSnapshot({
  cacheDir: resolve(stringFlag(flags, 'cache', '.cache/harvest')),
  outDir: resolve(stringFlag(flags, 'out', 'data')),
  sources: listFlag(flags, 'source'),
  ttlSeconds: numberFlag(flags, 'ttl', 900),
  log,
});

if (boolFlag(flags.json)) {
  log.out(JSON.stringify({ snapshotId: manifest.snapshotId, counts: manifest.counts, files: manifest.files, report }, null, 2));
} else {
  log.out(`snapshot ${manifest.snapshotId} -> ${report.outDir}`);
  log.out(`  items ${manifest.counts.total} (skill ${manifest.counts.skill}, mcp ${manifest.counts.mcp})`);
  log.out(`  with summary ${manifest.counts.withSummary}, installable ${manifest.counts.withInstall}, previews ${manifest.counts.withPreview}`);
  if (manifest.counts.pending || manifest.counts.failed) {
    log.out(`  outstanding: pending ${manifest.counts.pending}, failed ${manifest.counts.failed}`);
  }
  for (const file of manifest.files) {
    log.out(`  ${file.path}  ${(file.bytes / 1024).toFixed(1)} KiB raw, ${(file.br / 1024).toFixed(1)} KiB br`);
  }
}
