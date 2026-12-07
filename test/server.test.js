import assert from 'node:assert/strict';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { test } from 'node:test';
import { after, before, describe } from 'node:test';
import { createGalleryServer, etagMatches, negotiateEncoding, searchSnapshot } from '../src/server.js';
import { encodeId } from '../src/lib/ids.js';
import { buildFixtureSnapshot, cleanup, tempDir } from './helpers.js';

/**
 * @param {string} base
 * @param {string} path
 * @param {RequestInit & { headers?: Record<string, string> }} [init]
 */
async function get(base, path, init = {}) {
  const response = await fetch(`${base}${path}`, init);
  const raw = Buffer.from(await response.arrayBuffer());
  return { response, raw };
}

/**
 * `fetch` (undici) may already have decoded the body while keeping the `content-encoding` header,
 * so decoding is best-effort: the encoded bytes are attempted first, plain text is the fallback.
 *
 * @param {Buffer} raw @param {string | null} encoding
 */
function decode(raw, encoding) {
  try {
    if (encoding === 'br') return brotliDecompressSync(raw).toString('utf8');
    if (encoding === 'gzip') return gunzipSync(raw).toString('utf8');
  } catch {
    // Already decoded by the client.
  }
  return raw.toString('utf8');
}

describe('gallery server', () => {
  /** @type {Awaited<ReturnType<typeof buildFixtureSnapshot>>} */
  let snapshot;
  /** @type {Awaited<ReturnType<typeof createGalleryServer>>} */
  let server;
  let base = '';

  before(async () => {
    snapshot = await buildFixtureSnapshot();
    server = await createGalleryServer({ dataDir: snapshot.dataDir, refreshMs: 0 });
    base = await server.listen(0);
  });

  after(async () => {
    await server.close();
    await cleanup(snapshot.cacheDir);
    await cleanup(snapshot.dataDir);
  });

  test('the root describes the service and the current snapshot', async () => {
    const { response, raw } = await get(base, '/');
    assert.equal(response.status, 200);
    assert.match(String(response.headers.get('content-type')), /application\/json/);
    const body = JSON.parse(raw.toString('utf8'));
    assert.equal(body.service, 'ai-skill-gallery');
    assert.equal(body.snapshotId, snapshot.built.manifest.snapshotId);
    assert.equal(body.counts.total, 6);
  });

  test('the manifest is served with a strong etag and a 304 on revalidation', async () => {
    const first = await get(base, '/v1/manifest.json', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(first.response.status, 200);
    const etag = first.response.headers.get('etag');
    assert.ok(etag);

    const second = await get(base, '/v1/manifest.json', { headers: { 'if-none-match': String(etag) } });
    assert.equal(second.response.status, 304);
    assert.equal(second.raw.length, 0);
  });

  test('the catalog is served brotli-compressed and parses to the same items', async () => {
    const { response, raw } = await get(base, '/v1/catalog.json', { headers: { 'accept-encoding': 'br' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), 'br');
    assert.match(String(response.headers.get('cache-control')), /max-age=\d+/);
    const catalog = JSON.parse(decode(raw, 'br'));
    assert.equal(catalog.items.length, 6);
    const lut = catalog.items.find((/** @type {any} */ item) => item.id === 'skill:generate-lut');
    assert.equal(lut.name, 'Generate LUT');
    assert.match(lut.installCommand, /^npx skills add /);
    assert.equal(lut.detailState, 'ready');
  });

  test('gzip is negotiated when brotli is not offered', async () => {
    const { response, raw } = await get(base, '/v1/index.json', { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    const index = JSON.parse(decode(raw, 'gzip'));
    assert.equal(index.items.length, 6);
  });

  test('one item can be read by encoded id or by raw id', async () => {
    const encoded = await get(base, `/v1/items/${encodeId('mcp:notion')}.json`, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(encoded.response.status, 200);
    assert.equal(JSON.parse(encoded.raw.toString('utf8')).id, 'mcp:notion');

    const rawId = await get(base, `/v1/items/${encodeURIComponent('mcp:notion')}.json`, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(rawId.response.status, 200);

    const missing = await get(base, `/v1/items/${encodeId('mcp:nope')}.json`);
    assert.equal(missing.response.status, 404);
  });

  test('search filters by term, kind and source', async () => {
    const a = await get(base, '/v1/search?q=lut', { headers: { 'accept-encoding': 'identity' } });
    const body = JSON.parse(a.raw.toString('utf8'));
    assert.equal(body.total, 1);
    assert.equal(body.items[0].id, 'skill:generate-lut');

    const b = await get(base, '/v1/search?kind=mcp&limit=2', { headers: { 'accept-encoding': 'identity' } });
    const page = JSON.parse(b.raw.toString('utf8'));
    assert.equal(page.total, 3);
    assert.equal(page.count, 2, 'limit is honoured');
    assert.ok(page.items.every((/** @type {any} */ item) => item.kind === 'mcp'));

    const none = await get(base, '/v1/search?q=zzzz', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(JSON.parse(none.raw.toString('utf8')).total, 0);
  });

  test('the category index is served and adds up to the catalog', async () => {
    const { response, raw } = await get(base, '/v1/categories.json', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(response.status, 200);
    const body = JSON.parse(raw.toString('utf8'));
    assert.equal(body.total, 6);
    const sum = body.categories.reduce((/** @type {number} */ total, /** @type {any} */ category) => total + category.items, 0);
    assert.equal(sum, 6);

    const first = body.categories[0];
    const shard = await get(base, `/v1/categories/${first.id}.json`, { headers: { 'accept-encoding': 'identity' } });
    assert.equal(shard.response.status, 200);
    const entries = JSON.parse(shard.raw.toString('utf8'));
    assert.equal(entries.total, first.items);
    assert.equal(entries.items.length, first.items);
    for (const entry of entries.items) assert.equal(entry.category, first.id);

    const missing = await get(base, '/v1/categories/nope.json');
    assert.equal(missing.response.status, 404);
  });

  test('search can be narrowed to one category', async () => {
    const index = await get(base, '/v1/categories.json', { headers: { 'accept-encoding': 'identity' } });
    const categories = JSON.parse(index.raw.toString('utf8')).categories;
    const target = categories.find((/** @type {any} */ category) => category.items > 0);
    const filtered = await get(base, `/v1/search?category=${target.id}&limit=500`, { headers: { 'accept-encoding': 'identity' } });
    const body = JSON.parse(filtered.raw.toString('utf8'));
    assert.equal(body.total, target.items);
    for (const item of body.items) assert.equal(item.category, target.id);

    const none = await get(base, '/v1/search?category=nope', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(JSON.parse(none.raw.toString('utf8')).total, 0);
  });

  test('healthz reports the snapshot age', async () => {
    const { raw } = await get(base, '/healthz', { headers: { 'accept-encoding': 'identity' } });
    const health = JSON.parse(raw.toString('utf8'));
    assert.equal(health.ok, true);
    assert.equal(health.snapshotId, snapshot.built.manifest.snapshotId);
    assert.ok(health.ageSeconds >= 0);
    assert.equal(health.counts.total, 6);
  });

  test('HEAD returns headers without a body', async () => {
    const { response, raw } = await get(base, '/v1/catalog.json', { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(raw.length, 0);
    assert.ok(Number(response.headers.get('content-length')) > 0);
  });

  test('unknown routes and methods answer with a JSON error', async () => {
    const notFound = await get(base, '/v1/nope.json');
    assert.equal(notFound.response.status, 404);
    assert.match(notFound.raw.toString('utf8'), /"error"/);
    assert.equal(notFound.response.headers.get('access-control-allow-origin'), '*');

    const post = await fetch(`${base}/v1/catalog.json`, { method: 'POST' });
    assert.equal(post.status, 405);
    await post.arrayBuffer();
  });

  test('a directory without a snapshot answers 503 instead of crashing', async () => {
    const empty = await tempDir('empty');
    try {
      const bare = await createGalleryServer({ dataDir: empty, refreshMs: 0 });
      const address = await bare.listen(0);
      const response = await fetch(`${address}/v1/manifest.json`);
      assert.equal(response.status, 503);
      await response.arrayBuffer();
      const health = await fetch(`${address}/healthz`);
      assert.equal(JSON.parse(await health.text()).ok, false);
      await bare.close();
    } finally {
      await cleanup(empty);
    }
  });
});

test('encoding negotiation prefers brotli then gzip then identity', () => {
  assert.equal(negotiateEncoding('gzip, deflate, br'), 'br');
  assert.equal(negotiateEncoding('gzip, deflate'), 'gz');
  assert.equal(negotiateEncoding('identity'), 'identity');
  assert.equal(negotiateEncoding(undefined), 'identity');
});

test('etag matching handles lists, weak tags and wildcards', () => {
  assert.equal(etagMatches('"abc"', '"abc"'), true);
  assert.equal(etagMatches('W/"abc"', '"abc"'), true);
  assert.equal(etagMatches('"x", "abc"', '"abc"'), true);
  assert.equal(etagMatches('*', '"abc"'), true);
  assert.equal(etagMatches('"other"', '"abc"'), false);
  assert.equal(etagMatches(undefined, '"abc"'), false);
});

test('searchSnapshot walks the whole index, not just a page', async () => {
  const snapshot = await buildFixtureSnapshot();
  try {
    const server = await createGalleryServer({ dataDir: snapshot.dataDir, refreshMs: 0 });
    const loaded = server.snapshot;
    assert.ok(loaded);
    const { items, total } = searchSnapshot(loaded, new URL('http://x/v1/search?q=a&limit=1&offset=1'));
    assert.ok(total > 1);
    assert.equal(items.length, 1);
  } finally {
    await cleanup(snapshot.cacheDir);
    await cleanup(snapshot.dataDir);
  }
});
