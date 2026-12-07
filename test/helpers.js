/**
 * Test helpers: a fake network over the captured fixtures, and a temporary snapshot builder.
 * The fake records every request so a test can assert what the harvest did *not* fetch.
 */

import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpError } from '../src/lib/http.js';
import { harvest } from '../src/harvest.js';
import { buildSnapshot } from '../src/catalog.js';
import { ADAPTERS } from '../src/sources/index.js';

/** @param {string} name */
export function fixture(name) {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

/**
 * @typedef {object} Route
 * @property {string} body
 * @property {string} [etag]
 * @property {number} [status]
 */

/**
 * @param {Record<string, Route>} routes
 * @param {{ fail?: string[] }} [options]
 */
export function fakeNet(routes, options = {}) {
  /** @type {{ url: string, conditional: boolean }[]} */
  const calls = [];
  /** @type {any} */
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init = {}) => {
    const conditional = Boolean(init.ifNoneMatch || init.ifModifiedSince);
    calls.push({ url, conditional });
    if (options.fail?.includes(url)) throw new HttpError(`network down for ${url}`, { url, retryable: true });
    const route = routes[url];
    if (!route) throw new HttpError(`HTTP 404 for ${url}`, { status: 404, url });
    if (route.etag && init.ifNoneMatch === route.etag) {
      return { url, status: 304, body: '', notModified: true, etag: route.etag, ms: 1 };
    }
    if (route.status && route.status >= 400) throw new HttpError(`HTTP ${route.status} for ${url}`, { status: route.status, url });
    return { url, status: 200, body: route.body, notModified: false, etag: route.etag, lastModified: undefined, ms: 1 };
  };
  return { fetchImpl, calls };
}

/** The two sitemaps and the pages they list, from the captured fixtures. */
export const AGENTICSKILLS_ROUTES = {
  'https://agenticskills.io/sitemap.xml': { body: fixture('sitemap.xml'), etag: '"sm-1"' },
  'https://agenticskills.io/skills/generate-lut': { body: fixture('skill-page.html'), etag: '"lut-1"' },
  'https://agenticskills.io/skills/telegram-bot-ui': { body: fixture('skill-page-nested.html'), etag: '"tb-1"' },
  'https://agenticskills.io/skills/ghostpaw-affinity': { body: fixture('skill-page-collection.html'), etag: '"gp-1"' },
  'https://agenticskills.io/mcp/notion': { body: fixture('mcp-page.html'), etag: '"mn-1"' },
  'https://agenticskills.io/mcp/linear': { body: fixture('mcp-page-npx.html'), etag: '"ml-1"' },
  'https://agenticskills.io/mcp/hourtick': { body: fixture('mcp-page-manual.html'), etag: '"mh-1"' },
};

/** @param {string[]} [sources] */
export function adaptersFor(sources = ['agenticskills']) {
  return ADAPTERS.filter((adapter) => sources.includes(adapter.sourceId));
}

/** @param {string} prefix */
export async function tempDir(prefix) {
  return mkdtemp(join(tmpdir(), `gallery-${prefix}-`));
}

/** @param {string} dir */
export async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true });
}

/**
 * Harvest the fixtures into a temp cache and build a snapshot from it.
 *
 * @param {{ sources?: string[], previewLimit?: number, routes?: Record<string, Route>, fail?: string[], maxDetails?: number }} [options]
 */
export async function buildFixtureSnapshot(options = {}) {
  const cacheDir = await tempDir('cache');
  const dataDir = await tempDir('data');
  const routes = { ...AGENTICSKILLS_ROUTES, ...(options.routes ?? {}) };
  const net = fakeNet(routes, { fail: options.fail });
  const report = await harvest({
    adapters: adaptersFor(options.sources),
    cacheDir,
    concurrency: 4,
    previewLimit: options.previewLimit ?? 0,
    maxDetails: options.maxDetails ?? 0,
    fetchTextImpl: net.fetchImpl,
  });
  const built = await buildSnapshot({ cacheDir, outDir: dataDir });
  return { cacheDir, dataDir, report, built, calls: net.calls, readFile: (/** @type {string} */ name) => readFile(join(dataDir, name), 'utf8') };
}
