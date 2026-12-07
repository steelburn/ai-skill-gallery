/** Sitemap reading: both sites publish plain `<urlset>` documents today, but skill lists grow. */

/**
 * Every `<loc>` in a sitemap, in document order, de-duplicated.
 *
 * @param {string} xml
 * @returns {string[]}
 */
export function parseLocs(xml) {
  /** @type {string[]} */
  const locs = [];
  const seen = new Set();
  for (const match of String(xml ?? '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const loc = match[1].trim();
    if (!loc || seen.has(loc)) continue;
    seen.add(loc);
    locs.push(loc);
  }
  return locs;
}

/**
 * A sitemap index points at more sitemaps (`<sitemapindex>`); a urlset lists pages.
 *
 * @param {string} xml
 * @returns {boolean}
 */
export function isSitemapIndex(xml) {
  return /<sitemapindex\b/i.test(String(xml ?? ''));
}
