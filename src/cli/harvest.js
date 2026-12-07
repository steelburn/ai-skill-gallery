#!/usr/bin/env node
/**
 * `npm run harvest` — the only command that talks to the source sites.
 *
 * Exit codes: 0 everything listed and read (or already cached), 1 a source listing failed and no
 * cached listing existed, 2 usage error.
 */

import { resolve } from 'node:path';
import { boolFlag, HELP, listFlag, numberFlag, parseArgs, stringFlag } from '../lib/args.js';
import { createLogger } from '../lib/logger.js';
import { harvest } from '../harvest.js';
import { selectAdapters } from '../sources/index.js';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.help) {
  process.stdout.write(HELP.harvest);
  process.exit(0);
}

const log = createLogger({ quiet: boolFlag(flags.quiet), verbose: boolFlag(flags.verbose), json: boolFlag(flags.json) });

/** @type {import('../sources/index.js').ADAPTERS} */
let adapters;
try {
  adapters = selectAdapters(listFlag(flags, 'source'));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
}

const report = await harvest({
  adapters,
  cacheDir: resolve(stringFlag(flags, 'cache', '.cache/harvest')),
  concurrency: numberFlag(flags, 'concurrency', 6),
  timeoutMs: numberFlag(flags, 'timeout', 12_000),
  retries: numberFlag(flags, 'retries', 2),
  maxAgeMs: numberFlag(flags, 'max-age', 24) * 60 * 60_000,
  force: boolFlag(flags.force),
  maxDetails: numberFlag(flags, 'max-details', 0),
  budgetMs: numberFlag(flags, 'budget', 0) * 1000,
  previewLimit: numberFlag(flags, 'preview', 0),
  log,
  onProgress: ({ done, total, failed, elapsedMs }) => {
    if (done % 200 === 0) log.info('progress', { done, total, failed, elapsedMs, perSecond: Math.round(done / (elapsedMs / 1000 || 1)) });
  },
});

if (boolFlag(flags.json)) log.out(JSON.stringify(report, null, 2));
else {
  for (const source of report.sources) {
    log.out(
      [
        `${source.sourceId}: listed=${source.listed} cached=${source.known} fetched=${source.fetched}`,
        `304=${source.notModified} failed=${source.failed} pending=${Math.max(source.listed - source.known, 0)}`,
        source.staleListing ? '(stale listing)' : '',
        source.error ? `error=${source.error}` : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  log.out(`done in ${(report.elapsedMs / 1000).toFixed(1)}s${report.previewsFetched ? `, ${report.previewsFetched} previews` : ''}`);
}

const fatal = report.sources.filter((source) => source.listed === 0 && source.error);
process.exit(fatal.length ? 1 : 0);
