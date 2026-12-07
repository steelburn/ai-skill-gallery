/**
 * Incremental harvest cache.
 *
 * One JSONL store per source: the sitemap listing plus one record per entry. It is what makes a
 * re-harvest cheap — an unchanged page answers `304` and costs a few hundred bytes, a changed
 * page only costs its own body, and a failed run never loses what was already harvested.
 *
 * @typedef {import('./types.js').CatalogItem} CatalogItem
 */

import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * @typedef {object} DetailRecord
 * @property {string} id
 * @property {string} url
 * @property {string} fetchedAt
 * @property {string} detailHash  fingerprint of the parsed detail (not of the page bytes)
 * @property {string} [etag]
 * @property {string} [lastModified]
 * @property {number} [parserVersion] which parser produced `detail`; an older one is re-read
 * @property {Partial<CatalogItem>} detail
 */

/**
 * @typedef {object} SourceStore
 * @property {string} sourceId
 * @property {string} [listedAt]
 * @property {string[]} [sitemaps]
 * @property {CatalogItem[]} items
 * @property {Map<string, DetailRecord>} details
 */

export class HarvestCache {
  /** @param {string} root */
  constructor(root) {
    this.root = root;
    /** @type {Map<string, SourceStore>} */
    this.stores = new Map();
    /** @type {Map<string, DetailRecord[]>} */
    this.journals = new Map();
  }

  /**
   * @param {string} root
   * @returns {Promise<HarvestCache>}
   */
  static async open(root) {
    const cache = new HarvestCache(root);
    await mkdir(root, { recursive: true });
    return cache;
  }

  /** @param {string} sourceId */
  pathFor(sourceId) {
    return join(this.root, `${sourceId.replace(/[^a-z0-9._-]/gi, '_')}.jsonl`);
  }

  /**
   * Read one source's store into memory. A truncated last line (interrupted run) is tolerated.
   *
   * @param {string} sourceId
   * @returns {Promise<SourceStore>}
   */
  async load(sourceId) {
    const existing = this.stores.get(sourceId);
    if (existing) return existing;
    /** @type {SourceStore} */
    const store = { sourceId, items: [], details: new Map() };
    let raw = '';
    try {
      raw = await readFile(this.pathFor(sourceId), 'utf8');
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      /** @type {any} */
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry?.type === 'listing') {
        store.listedAt = entry.listedAt;
        store.sitemaps = entry.sitemaps;
        store.items = Array.isArray(entry.items) ? entry.items : [];
      } else if (entry?.type === 'detail' && typeof entry.id === 'string' && entry.detail) {
        store.details.set(entry.id, {
          id: entry.id,
          url: entry.url,
          fetchedAt: entry.fetchedAt,
          detailHash: entry.detailHash,
          parserVersion: entry.parserVersion,
          etag: entry.etag,
          lastModified: entry.lastModified,
          detail: entry.detail,
        });
      }
    }
    this.stores.set(sourceId, store);
    return store;
  }

  /**
   * Replace the listing for a source (the sitemap is authoritative for membership).
   *
   * @param {string} sourceId
   * @param {{ items: CatalogItem[], sitemaps: string[] }} listing
   */
  async setListing(sourceId, listing) {
    const store = await this.load(sourceId);
    store.items = listing.items;
    store.sitemaps = listing.sitemaps;
    store.listedAt = new Date().toISOString();
  }

  /**
   * @param {string} sourceId
   * @param {DetailRecord} record
   */
  async putDetail(sourceId, record) {
    const store = await this.load(sourceId);
    store.details.set(record.id, record);
    const journal = this.journals.get(sourceId) ?? [];
    journal.push(record);
    this.journals.set(sourceId, journal);
  }

  /**
   * Append the queued detail records to their JSONL file without rewriting the store.
   *
   * `save()` is atomic but runs once, at the end of a harvest, so a run killed mid-way (Ctrl-C, a
   * CI timeout, a reboot) would lose every page it already paid for. A flush costs one append
   * instead of a whole-file rewrite, which is what lets a 20 000-page backfill checkpoint as it
   * goes. Writing a record twice is harmless — `load()` keeps the last line per id — and the
   * leading newline closes off a line torn by an earlier hard kill, so batches never glue onto it.
   *
   * @param {string[]} [sourceIds]
   * @returns {Promise<number>} how many records were written
   */
  async flushJournal(sourceIds) {
    const ids = sourceIds ?? [...this.journals.keys()];
    let written = 0;
    for (const sourceId of ids) {
      const journal = this.journals.get(sourceId);
      if (!journal?.length) continue;
      // Take the batch synchronously: records queued while the append is in flight stay for the
      // next flush instead of being dropped.
      const batch = journal.splice(0, journal.length);
      const body = batch.map((record) => JSON.stringify({ type: 'detail', ...record })).join('\n');
      const path = this.pathFor(sourceId);
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `\n${body}\n`, 'utf8');
      written += batch.length;
    }
    return written;
  }

  /**
   * @param {string} sourceId
   * @param {string} id
   */
  getDetail(sourceId, id) {
    return this.stores.get(sourceId)?.details.get(id);
  }

  /**
   * Persist every dirty store. Written to a temp file and renamed so an interrupted run cannot
   * leave a half-written cache behind.
   *
   * @param {string[]} [sourceIds]
   */
  async save(sourceIds) {
    const ids = sourceIds ?? [...this.stores.keys()];
    for (const sourceId of ids) {
      const store = this.stores.get(sourceId);
      if (!store) continue;
      const queued = this.journals.get(sourceId)?.length ?? 0;
      /** @type {string[]} */
      const lines = [];
      if (store.items.length) {
        lines.push(
          JSON.stringify({ type: 'listing', listedAt: store.listedAt, sitemaps: store.sitemaps, items: store.items }),
        );
      }
      for (const record of store.details.values()) {
        lines.push(JSON.stringify({ type: 'detail', ...record }));
      }
      const path = this.pathFor(sourceId);
      await mkdir(dirname(path), { recursive: true });
      const temp = `${path}.tmp`;
      await writeFile(temp, `${lines.join('\n')}\n`, 'utf8');
      await rename(temp, path);
      // The rewrite already contains every queued record; drop those, keep anything put while the
      // write was in flight so the next flush still persists it.
      this.journals.get(sourceId)?.splice(0, queued);
    }
  }

  /** @param {string} sourceId */
  stats(sourceId) {
    const store = this.stores.get(sourceId);
    return {
      items: store?.items.length ?? 0,
      details: store?.details.size ?? 0,
      listedAt: store?.listedAt,
    };
  }
}
