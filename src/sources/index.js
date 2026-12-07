/** Adapter registry. Adding a source means adding a file here and nothing else. */

import * as agenticskills from './agenticskills.js';
import * as skillsSh from './skills-sh.js';
import { parseLocs } from '../lib/sitemap.js';

/** @typedef {import('../types.js').SourceAdapter} SourceAdapter */
/** @typedef {import('../types.js').CatalogItem} CatalogItem */

/** @type {SourceAdapter} */
const agenticskillsAdapter = {
  sourceId: 'agenticskills',
  label: 'agenticskills.io',
  origin: agenticskills.origin,
  // The page's own category/tags are parsed here, so older records have to be re-read once.
  parserVersion: 1,
  async collect(read) {
    /** @type {CatalogItem[]} */
    const items = [];
    for (const sitemap of agenticskills.sitemaps) {
      items.push(...agenticskills.itemsFromSitemap(await read(sitemap)));
    }
    return { sitemaps: agenticskills.sitemaps, items };
  },
  parseDetail: agenticskills.parseDetail,
};

/** @type {SourceAdapter} */
const skillsShAdapter = {
  sourceId: 'skills.sh',
  label: 'skills.sh',
  origin: skillsSh.origin,
  async collect(read) {
    const index = await read(skillsSh.sitemapIndex);
    const sitemaps = /<sitemapindex\b/i.test(index)
      ? parseLocs(index).filter((loc) => /\.xml$/i.test(loc))
      : [skillsSh.sitemapIndex];
    /** @type {CatalogItem[]} */
    const items = [];
    const seen = new Set();
    for (const sitemap of sitemaps) {
      const xml = sitemap === skillsSh.sitemapIndex ? index : await read(sitemap);
      for (const item of skillsSh.itemsFromSitemap(xml)) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    return { sitemaps, items };
  },
  parseDetail: skillsSh.parseDetail,
};

/** @type {SourceAdapter[]} */
export const ADAPTERS = [agenticskillsAdapter, skillsShAdapter];

/** @type {SourceAdapter[]} */
export const ALL_SOURCES = ADAPTERS;

/**
 * @param {string} id
 * @returns {SourceAdapter}
 */
export function adapterFor(id) {
  const adapter = ADAPTERS.find((candidate) => candidate.sourceId === id);
  if (!adapter) throw new Error(`unknown gallery source "${id}" (known: ${ADAPTERS.map((a) => a.sourceId).join(', ')})`);
  return adapter;
}

/** @param {string[]} ids */
export function selectAdapters(ids) {
  return ids.length ? ids.map(adapterFor) : ADAPTERS;
}
