/**
 * The gallery server: read-only, snapshot-backed, and deliberately dumb.
 *
 * It never contacts a source site. Everything it answers comes from the files `catalog.js` wrote,
 * so a request is a memory read plus a write. Prebuilt brotli/gzip variants are shipped as-is,
 * strong ETags make a warm client revalidation a `304` with no body, and a refresh of the snapshot
 * on disk is picked up without a restart.
 *
 * @typedef {import('./types.js').CatalogItem} CatalogItem
 * @typedef {import('./lib/logger.js').Logger} Logger
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { decodeId, fingerprint } from './lib/ids.js';

/** @typedef {'identity' | 'br' | 'gz'} Encoding */

const JSON_TYPE = 'application/json; charset=utf-8';

/**
 * @typedef {object} Snapshot
 * @property {any} manifest
 * @property {CatalogItem[]} items
 * @property {Map<string, CatalogItem>} byId
 * @property {Map<string, string>} haystack
 * @property {Map<string, string>} itemEtags
 * @property {Map<string, { body: Buffer, br?: Buffer, gz?: Buffer, etag: string, type: string }>} artifacts
 * @property {string} loadedAt
 */

/**
 * @param {string} dataDir
 * @returns {Promise<Snapshot | undefined>}
 */
export async function loadSnapshot(dataDir) {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(dataDir, 'manifest.json'), 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return undefined;
    throw error;
  }
  const catalogFile = join(dataDir, 'catalog.json');
  const catalog = JSON.parse(await readFile(catalogFile, 'utf8'));
  /** @type {CatalogItem[]} */
  const items = Array.isArray(catalog.items) ? catalog.items : [];

  /** @type {Map<string, CatalogItem>} */
  const byId = new Map();
  /** @type {Map<string, string>} */
  const haystack = new Map();
  /** @type {Map<string, string>} */
  const itemEtags = new Map();
  for (const item of items) {
    byId.set(item.id, item);
    haystack.set(
      item.id,
      [item.name, item.slug, item.summary, item.author, item.repo, item.id, item.source].filter(Boolean).join(' ').toLowerCase(),
    );
    itemEtags.set(item.id, `"i-${fingerprint(`${item.id}:${JSON.stringify(item)}`, 24)}"`);
  }

  /** @type {Map<string, { body: Buffer, br?: Buffer, gz?: Buffer, etag: string, type: string }>} */
  const artifacts = new Map();
  for (const file of manifest.files ?? []) {
    const absolute = join(dataDir, String(file.path).replace(/^\/v1\//, ''));
    const body = await readFile(absolute);
    /** @type {{ body: Buffer, br?: Buffer, gz?: Buffer, etag: string, type: string }} */
    const artifact = { body, etag: `"${String(file.sha256).slice(0, 40)}"`, type: JSON_TYPE };
    try {
      artifact.br = await readFile(`${absolute}.br`);
    } catch {
      // Precompressed variants are optional; the server can compress on demand.
    }
    try {
      artifact.gz = await readFile(`${absolute}.gz`);
    } catch {
      // Ignored: brotli is preferred anyway.
    }
    artifacts.set(String(file.path), artifact);
  }

  // `manifest.json` itself is not in `files`; serve it from the parsed copy.
  const manifestBody = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  artifacts.set('/v1/manifest.json', {
    body: manifestBody,
    br: tryCompress(manifestBody, 'br'),
    gz: tryCompress(manifestBody, 'gz'),
    etag: `"${fingerprint(manifestBody.toString('utf8'), 40)}"`,
    type: JSON_TYPE,
  });

  return { manifest, items, byId, haystack, itemEtags, artifacts, loadedAt: new Date().toISOString() };
}

/**
 * @param {Buffer} body
 * @param {Encoding} encoding
 * @returns {Buffer | undefined}
 */
function tryCompress(body, encoding) {
  try {
    return encoding === 'br' ? brotliCompressSync(body) : gzipSync(body);
  } catch {
    return undefined;
  }
}

/**
 * @param {string | undefined} header
 * @returns {Encoding}
 */
export function negotiateEncoding(header) {
  const value = String(header ?? '').toLowerCase();
  if (/\bbr\b/.test(value)) return 'br';
  if (/\bgzip\b/.test(value)) return 'gz';
  return 'identity';
}

/**
 * `If-None-Match` may list several tags and may use the weak form.
 *
 * @param {string | undefined} header
 * @param {string} etag
 * @returns {boolean}
 */
export function etagMatches(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const bare = etag.replace(/^W\//, '').replace(/"/g, '');
  return header
    .split(',')
    .map((part) => part.trim().replace(/^W\//, '').replace(/"/g, ''))
    .some((part) => part === bare);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ body: string | Buffer, br?: Buffer, gz?: Buffer, etag: string, type?: string, maxAge: number, status?: number }} options
 */
function send(req, res, options) {
  const body = typeof options.body === 'string' ? Buffer.from(options.body, 'utf8') : options.body;
  const etag = options.etag;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', `public, max-age=${options.maxAge}, stale-while-revalidate=86400`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Encoding');
  res.setHeader('Vary', 'Accept-Encoding');
  if (etagMatches(req.headers['if-none-match'], etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }
  const encoding = negotiateEncoding(req.headers['accept-encoding']);
  /** @type {Buffer} */
  let payload = body;
  /** @type {string | undefined} */
  let contentEncoding;
  if (encoding === 'br') {
    const br = options.br ?? tryCompress(body, 'br');
    if (br) {
      payload = br;
      contentEncoding = 'br';
    }
  } else if (encoding === 'gz') {
    const gz = options.gz ?? tryCompress(body, 'gz');
    if (gz) {
      payload = gz;
      contentEncoding = 'gzip';
    }
  }
  res.statusCode = options.status ?? 200;
  res.setHeader('Content-Type', options.type ?? JSON_TYPE);
  if (contentEncoding) res.setHeader('Content-Encoding', contentEncoding);
  res.setHeader('Content-Length', String(payload.length));
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} message
 */
function fail(req, res, status, message) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  send(req, res, { status, body: `${JSON.stringify({ error: message })}\n`, etag: `"err-${status}-${fingerprint(message, 8)}"`, maxAge: 0 });
}

/**
 * @param {Snapshot} snapshot
 * @param {URL} url
 * @returns {{ items: CatalogItem[], total: number }}
 */
export function searchSnapshot(snapshot, url) {
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const kind = url.searchParams.get('kind');
  const source = url.searchParams.get('source');
  const category = (url.searchParams.get('category') ?? '').trim().toLowerCase() || undefined;
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 50) || 50, 1), 500);
  const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
  const terms = q.split(/\s+/).filter(Boolean);

  /** @type {CatalogItem[]} */
  const matched = [];
  for (const item of snapshot.items) {
    if (kind && item.kind !== kind) continue;
    if (source && item.source !== source) continue;
    if (category && (item.category ?? 'other') !== category) continue;
    if (terms.length) {
      const text = snapshot.haystack.get(item.id) ?? '';
      if (!terms.every((term) => text.includes(term))) continue;
    }
    matched.push(item);
  }
  return { items: matched.slice(offset, offset + limit), total: matched.length };
}

/**
 * @typedef {object} ServerOptions
 * @property {string} dataDir
 * @property {Logger} [log]
 * @property {number} [refreshMs]   how often to look for a newer snapshot on disk (0 = never)
 */

/**
 * @param {ServerOptions} options
 */
export async function createGalleryServer(options) {
  const { dataDir, log, refreshMs = 15_000 } = options;
  /** @type {Snapshot | undefined} */
  let snapshot = await loadSnapshot(dataDir);
  let manifestMtime = await mtimeOf(join(dataDir, 'manifest.json'));

  /**
   * Pick up a refreshed snapshot without dropping the process. The files are immutable, so a
   * reload is just swapping one map for another.
   */
  const reloadIfChanged = async () => {
    const next = await mtimeOf(join(dataDir, 'manifest.json'));
    if (next === manifestMtime) return;
    try {
      const loaded = await loadSnapshot(dataDir);
      if (loaded) {
        snapshot = loaded;
        manifestMtime = next;
        log?.info('snapshot reloaded', { snapshotId: loaded.manifest.snapshotId, items: loaded.items.length });
      }
    } catch (error) {
      log?.warn('snapshot reload failed', { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const timer = refreshMs > 0 ? setInterval(() => void reloadIfChanged(), refreshMs) : undefined;
  timer?.unref?.();

  const maxAge = () => Number(snapshot?.manifest.ttlSeconds ?? 900);

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  const handle = async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': 'if-none-match, accept-encoding, content-type',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(req, res, 405, 'only GET, HEAD and OPTIONS are supported');
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/' || path === '/v1') {
      const current = snapshot;
      send(req, res, {
        body: `${JSON.stringify({
          service: 'ai-skill-gallery',
          schema: current?.manifest.schema ?? 'ai-skill-gallery/v1',
          snapshotId: current?.manifest.snapshotId ?? null,
          generatedAt: current?.manifest.generatedAt ?? null,
          counts: current?.manifest.counts ?? { total: 0 },
          paths: current?.manifest.paths ?? null,
        }, null, 2)}\n`,
        etag: `"${fingerprint(current?.manifest.snapshotId ?? 'empty', 16)}"`,
        maxAge: maxAge(),
      });
      return;
    }

    if (path === '/healthz') {
      const current = snapshot;
      const generatedAt = current?.manifest.generatedAt;
      const ageSeconds = generatedAt ? Math.round((Date.now() - Date.parse(generatedAt)) / 1000) : null;
      send(req, res, {
        body: `${JSON.stringify({
          ok: Boolean(current),
          snapshotId: current?.manifest.snapshotId ?? null,
          generatedAt: generatedAt ?? null,
          ageSeconds,
          counts: current?.manifest.counts ?? { total: 0 },
          loadedAt: current?.loadedAt ?? null,
        })}\n`,
        etag: `"hz-${fingerprint(`${current?.manifest.snapshotId ?? 'empty'}:${ageSeconds}`, 16)}"`,
        maxAge: 0,
      });
      return;
    }

    if (!snapshot) {
      fail(req, res, 503, 'no snapshot built yet: run "npm run refresh"');
      return;
    }

    if (path === '/v1/search') {
      const { items, total } = searchSnapshot(snapshot, url);
      const body = JSON.stringify({
        schema: snapshot.manifest.schema,
        snapshotId: snapshot.manifest.snapshotId,
        total,
        count: items.length,
        items,
      });
      send(req, res, { body, etag: `"s-${fingerprint(`${snapshot.manifest.snapshotId}:${url.search}:${body}`, 24)}"`, maxAge: maxAge() });
      return;
    }

    const itemMatch = /^\/v1\/items\/(.+)\.json$/.exec(path);
    if (itemMatch) {
      const key = decodeURIComponent(itemMatch[1]);
      const id = snapshot.byId.has(key) ? key : decodeId(key);
      const item = id ? snapshot.byId.get(id) : undefined;
      if (!item) {
        fail(req, res, 404, `unknown item "${key}"`);
        return;
      }
      send(req, res, {
        body: `${JSON.stringify(item, null, 2)}\n`,
        etag: snapshot.itemEtags.get(item.id) ?? `"i-${fingerprint(item.id, 24)}"`,
        maxAge: maxAge(),
      });
      return;
    }

    const artifact = snapshot.artifacts.get(path);
    if (artifact) {
      send(req, res, { body: artifact.body, br: artifact.br, gz: artifact.gz, etag: artifact.etag, maxAge: maxAge() });
      return;
    }

    fail(req, res, 404, `no route for ${path}`);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      log?.error('request failed', { url: req.url, error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) fail(req, res, 500, 'internal error');
      else res.end();
    });
  });

  return {
    server,
    handle,
    /** @returns {Snapshot | undefined} */
    get snapshot() {
      return snapshot;
    },
    dataDir,
    async listen(/** @type {number} */ port, /** @type {string} */ host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve(undefined);
        });
      });
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      log?.info('gallery server listening', { url: `http://${host}:${actualPort}` });
      return `http://${host}:${actualPort}`;
    },
    async close() {
      if (timer) clearInterval(timer);
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

/**
 * @param {string} path
 * @returns {Promise<number>}
 */
async function mtimeOf(path) {
  try {
    const info = await stat(path);
    return info.mtimeMs;
  } catch {
    return 0;
  }
}

