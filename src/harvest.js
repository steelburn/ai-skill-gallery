/**
 * Harvest: turn the two upstream sites into a local cache of catalog entries.
 *
 * This is the only stage that touches the network. It is incremental (unchanged pages answer
 * `304`), bounded (`--budget-ms`, `--max-details`) and resumable — a run that stops early leaves
 * the remaining entries marked pending for the next one.
 *
 * @typedef {import('./types.js').CatalogItem} CatalogItem
 * @typedef {import('./types.js').SourceAdapter} SourceAdapter
 * @typedef {import('./lib/logger.js').Logger} Logger
 */

import { HarvestCache } from './cache.js';
import { fetchText as defaultFetchText, HttpError, mapLimit } from './lib/http.js';
import { fingerprint } from './lib/ids.js';

const DAY_MS = 24 * 60 * 60_000;

/**
 * Bumped whenever the detail parsers change. Records written by an older parser are treated as
 * pending, so a deploy re-reads the affected pages instead of serving a stale shape forever
 * (a `304` keeps the cached detail by design, so an age check alone would never refresh it).
 */
export const PARSER_VERSION = 2;

/**
 * Effective parser version for one source.
 *
 * The global `PARSER_VERSION` invalidates every source (bump it when `lib/text.js` or the cached
 * shape changes). A source may declare its own `parserVersion` to invalidate only itself when just
 * *its* parsing changed — otherwise every small adapter tweak would cost a re-read of 20 000 pages.
 * `× 100` keeps the two lineages apart: with the global at 3 and a source at 1 that source's
 * version is 301, so a later global bump to 4 re-reads it as well.
 *
 * @param {{ parserVersion?: number }} adapter
 * @returns {number}
 */
export function parserVersionOf(adapter) {
  return adapter.parserVersion === undefined ? PARSER_VERSION : PARSER_VERSION * 100 + adapter.parserVersion;
}

/** Bytes of a `SKILL.md` kept for the preview — enough to show the model's entry point. */
const PREVIEW_CHARS = 1500;
const PREVIEW_LINES = 40;

/**
 * Detail records buffered before they are appended to the cache file. A 20 000-page backfill runs
 * for tens of minutes; without these checkpoints a killed run would lose every page it fetched.
 */
const JOURNAL_FLUSH_EVERY = 200;

/**
 * @typedef {object} HarvestOptions
 * @property {SourceAdapter[]} adapters
 * @property {string} cacheDir
 * @property {number} [concurrency]
 * @property {number} [timeoutMs]
 * @property {number} [retries]
 * @property {number} [maxAgeMs]        re-read a detail page older than this (default 1 day)
 * @property {boolean} [force]          ignore the age, re-read everything listed
 * @property {number} [maxDetails]      stop after this many page reads (0 = unlimited)
 * @property {number} [budgetMs]        stop scheduling new reads after this wall-clock budget
 * @property {number} [previewLimit]    how many SKILL.md files to fetch for previews (0 = none)
 * @property {AbortSignal} [signal]
 * @property {Logger} [log]
 * @property {typeof defaultFetchText} [fetchTextImpl]
 * @property {(progress: HarvestProgress) => void} [onProgress]
 */

/**
 * @typedef {object} SourceReport
 * @property {string} sourceId
 * @property {number} listed
 * @property {number} known
 * @property {number} fetched
 * @property {number} notModified
 * @property {number} failed
 * @property {number} pending
 * @property {boolean} staleListing
 * @property {string} [error]
 */

/**
 * @typedef {object} HarvestProgress
 * @property {string} sourceId
 * @property {number} done
 * @property {number} total
 * @property {number} failed
 * @property {number} elapsedMs
 */

/**
 * @typedef {object} HarvestReport
 * @property {SourceReport[]} sources
 * @property {number} elapsedMs
 * @property {boolean} budgetExhausted
 * @property {number} previewsFetched
 */

/**
 * The first lines of a SKILL.md, blank leading lines trimmed.
 *
 * @param {string} markdown
 * @returns {string}
 */
export function previewOf(markdown) {
  const lines = String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const start = lines.findIndex((line) => line.trim().length > 0);
  if (start < 0) return '';
  return lines.slice(start, start + PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS).trimEnd();
}

/**
 * @param {HarvestOptions} options
 * @returns {Promise<HarvestReport>}
 */
export async function harvest(options) {
  const {
    adapters,
    cacheDir,
    concurrency = 6,
    timeoutMs = 12_000,
    retries = 2,
    maxAgeMs = DAY_MS,
    force = false,
    maxDetails = 0,
    budgetMs = 0,
    previewLimit = 0,
    signal,
    log,
    fetchTextImpl = defaultFetchText,
    onProgress,
  } = options;

  const started = Date.now();
  const deadline = budgetMs > 0 ? started + budgetMs : 0;
  const budgetLeft = () => (deadline === 0 ? Infinity : deadline - Date.now());
  const cache = await HarvestCache.open(cacheDir);
  /** @type {string[]} */
  const readErrors = [];

  /** @param {string} url */
  const read = async (url) => {
    const response = await fetchTextImpl(url, {
      timeoutMs,
      retries,
      signal,
      onRetry: ({ attempt, delayMs, reason }) => log?.debug('harvest retry', { url, attempt, delayMs, reason }),
    });
    return response.body;
  };

  /** @type {SourceReport[]} */
  const reports = [];
  /** @type {{ adapter: SourceAdapter, items: CatalogItem[], pending: CatalogItem[] }[]} */
  const plans = [];

  for (const adapter of adapters) {
    const report = {
      sourceId: adapter.sourceId,
      listed: 0,
      known: 0,
      fetched: 0,
      notModified: 0,
      failed: 0,
      pending: 0,
      staleListing: false,
    };
    /** @type {CatalogItem[]} */
    let items = [];
    try {
      log?.info('harvest listing', { source: adapter.sourceId });
      const listing = await adapter.collect(read);
      await cache.setListing(adapter.sourceId, listing);
      items = listing.items;
      log?.info('harvest listed', { source: adapter.sourceId, items: items.length, sitemaps: listing.sitemaps.length });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      readErrors.push(`${adapter.sourceId}: ${message}`);
      const store = await cache.load(adapter.sourceId);
      items = store.items;
      report.staleListing = items.length > 0;
      report.error = message;
      log?.warn('harvest listing failed, using cached listing', { source: adapter.sourceId, items: items.length, error: message });
    }

    const store = await cache.load(adapter.sourceId);
    const now = Date.now();
    const version = parserVersionOf(adapter);
    const pending = items.filter((item) => {
      const record = store.details.get(item.id);
      if (!record) return true;
      if (record.parserVersion !== version) return true;
      if (force) return true;
      const age = now - Date.parse(record.fetchedAt ?? '');
      return !Number.isFinite(age) || age > maxAgeMs;
    });
    report.listed = items.length;
    report.known = items.filter((item) => store.details.has(item.id)).length;
    report.pending = pending.length;
    reports.push(report);
    plans.push({ adapter, items, pending });
  }

  const queue = plans.flatMap((plan) => plan.pending.map((item) => ({ adapter: plan.adapter, item })));
  const limited = maxDetails > 0 ? queue.slice(0, maxDetails) : queue;
  const total = limited.length;
  let done = 0;
  let failed = 0;
  let budgetExhausted = false;

  log?.info('harvest details', { total, concurrency });

  await mapLimit(limited, concurrency, async ({ adapter, item }) => {
    if (budgetLeft() <= 0) {
      budgetExhausted = true;
      return;
    }
    const store = await cache.load(adapter.sourceId);
    const record = store.details.get(item.id);
    // A record written by an older parser must come back as a full page, not a 304.
    const version = parserVersionOf(adapter);
    const revalidate = record?.parserVersion === version;
    try {
      const response = await fetchTextImpl(item.url, {
        timeoutMs,
        retries,
        signal,
        ifNoneMatch: revalidate ? record?.etag : undefined,
        ifModifiedSince: revalidate ? record?.lastModified : undefined,
        onRetry: ({ attempt, delayMs, reason }) =>
          log?.debug('harvest retry', { url: item.url, attempt, delayMs, reason }),
      });
      if (response.notModified && record) {
        await cache.putDetail(adapter.sourceId, { ...record, fetchedAt: new Date().toISOString() });
        reports.find((r) => r.sourceId === adapter.sourceId).notModified += 1;
      } else {
        const detail = adapter.parseDetail(response.body, item);
        const detailHash = fingerprint(JSON.stringify(detail));
        await cache.putDetail(adapter.sourceId, {
          id: item.id,
          url: item.url,
          fetchedAt: new Date().toISOString(),
          detailHash,
          parserVersion: version,
          etag: response.etag,
          lastModified: response.lastModified,
          detail: { ...detail, detailFetchedAt: new Date().toISOString() },
        });
        reports.find((r) => r.sourceId === adapter.sourceId).fetched += 1;
      }
    } catch (error) {
      failed += 1;
      reports.find((r) => r.sourceId === adapter.sourceId).failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      await cache.putDetail(adapter.sourceId, {
        id: item.id,
        url: item.url,
        fetchedAt: new Date().toISOString(),
        detailHash: record?.detailHash ?? '',
        parserVersion: record?.parserVersion,
        etag: record?.etag,
        lastModified: record?.lastModified,
        detail: { ...(record?.detail ?? {}), detailState: record ? (record.detail.detailState ?? 'ready') : 'error', detailError: message },
      });
      log?.warn('harvest detail failed', { id: item.id, error: message, status: error instanceof HttpError ? error.status : undefined });
    } finally {
      done += 1;
      // Checkpoint as we go: `save()` only runs at the end of the harvest, so on its own it would
      // leave a killed backfill with nothing on disk.
      if (done % JOURNAL_FLUSH_EVERY === 0) await cache.flushJournal();
      if (done % 50 === 0 || done === total) {
        onProgress?.({ sourceId: '*', done, total, failed, elapsedMs: Date.now() - started });
      }
    }
  });

  // Persist the tail of the batch too, in case the process dies before `save()` below.
  await cache.flushJournal();

  const previewsFetched = await enrichPreviews({
    plans,
    cache,
    read,
    log,
    signal,
    timeoutMs,
    retries,
    limit: previewLimit,
    deadline,
    fetchTextImpl,
  });

  await cache.save(adapters.map((adapter) => adapter.sourceId));

  const elapsedMs = Date.now() - started;
  log?.info('harvest done', { elapsedMs, fetched: reports.reduce((sum, r) => sum + r.fetched, 0), failed, previewsFetched });
  return { sources: reports, elapsedMs, budgetExhausted, previewsFetched, readErrors };
}

/**
 * Read the first resolvable `SKILL.md` per skill so an install never has to guess a path. Bounded
 * on purpose: it is the most expensive part of the harvest and the least urgent.
 *
 * @param {{
 *   plans: { adapter: SourceAdapter, items: CatalogItem[] }[],
 *   cache: HarvestCache,
 *   read: (url: string) => Promise<string>,
 *   log?: Logger,
 *   signal?: AbortSignal,
 *   timeoutMs: number,
 *   retries: number,
 *   limit: number,
 *   deadline: number,
 *   fetchTextImpl: typeof defaultFetchText,
 * }} input
 * @returns {Promise<number>}
 */
async function enrichPreviews(input) {
  const { plans, cache, log, signal, timeoutMs, retries, limit, deadline, fetchTextImpl } = input;
  if (limit <= 0) return 0;
  /** @type {{ sourceId: string, id: string, urls: string[] }[]} */
  const queue = [];
  for (const { adapter } of plans) {
    const store = await cache.load(adapter.sourceId);
    for (const record of store.details.values()) {
      const detail = record.detail;
      if (detail.skillPreview || detail.skillUrl) continue;
      const urls = detail.skillMarkdownUrls;
      if (!Array.isArray(urls) || urls.length === 0) continue;
      queue.push({ sourceId: adapter.sourceId, id: record.id, urls });
    }
  }
  const selected = queue.slice(0, limit);
  let fetched = 0;
  await mapLimit(selected, 4, async ({ sourceId, id, urls }) => {
    if (deadline !== 0 && Date.now() >= deadline) return;
    for (const url of urls) {
      try {
        const response = await fetchTextImpl(url, { timeoutMs, retries: 0, signal, accept: 'text/plain,*/*' });
        if (response.status !== 200) continue;
        const preview = previewOf(response.body);
        if (!preview) continue;
        const record = cache.getDetail(sourceId, id);
        if (!record) return;
        await cache.putDetail(sourceId, {
          ...record,
          detail: { ...record.detail, skillUrl: response.url || url, skillPreview: preview },
        });
        fetched += 1;
        return;
      } catch {
        // A missing candidate is expected: the candidate list is a guess, ordered by specificity.
      }
    }
    log?.debug('preview unresolved', { id });
  });
  return fetched;
}
