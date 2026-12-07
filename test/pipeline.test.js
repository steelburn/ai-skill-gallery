import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { harvest, parserVersionOf } from '../src/harvest.js';
import { buildSnapshot, normalizeItem } from '../src/catalog.js';
import { HarvestCache } from '../src/cache.js';
import { AGENTICSKILLS_ROUTES, adaptersFor, buildFixtureSnapshot, cleanup, fakeNet, tempDir } from './helpers.js';

test('harvest reads every listed page once and stores it in the cache', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const net = fakeNet(AGENTICSKILLS_ROUTES);
    const report = await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: net.fetchImpl, concurrency: 3 });

    assert.equal(report.sources[0].listed, 6);
    assert.equal(report.sources[0].fetched, 6);
    assert.equal(report.sources[0].failed, 0);
    assert.equal(net.calls.length, 7); // one sitemap + six pages

    const store = await HarvestCache.open(cacheDir).then((cache) => cache.load('agenticskills'));
    assert.equal(store.items.length, 6);
    assert.equal(store.details.size, 6);
    assert.equal(store.details.get('mcp:notion')?.detail.mcp?.name, 'monday-mcp');
  } finally {
    await cleanup(cacheDir);
  }
});

test('a second harvest revalidates instead of re-downloading', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const first = fakeNet(AGENTICSKILLS_ROUTES);
    await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: first.fetchImpl, concurrency: 3 });

    // maxAgeMs 0 = "treat everything as stale", the scheduled-refresh case.
    const second = fakeNet(AGENTICSKILLS_ROUTES);
    const report = await harvest({
      adapters: adaptersFor(),
      cacheDir,
      maxAgeMs: 0,
      fetchTextImpl: second.fetchImpl,
      concurrency: 3,
    });

    assert.equal(report.sources[0].pending, 6, 'every page is due for revalidation');
    assert.equal(report.sources[0].notModified, 6, 'every page answered 304');
    assert.equal(report.sources[0].fetched, 0);
    assert.equal(second.calls.filter((call) => call.conditional).length, 6, 'conditional requests were used');
  } finally {
    await cleanup(cacheDir);
  }
});

test('a page read older than max-age is refreshed, a fresh one is left alone', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const net = fakeNet(AGENTICSKILLS_ROUTES);
    await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: net.fetchImpl, concurrency: 3 });

    const again = fakeNet(AGENTICSKILLS_ROUTES);
    const report = await harvest({
      adapters: adaptersFor(),
      cacheDir,
      maxAgeMs: 60 * 60_000,
      fetchTextImpl: again.fetchImpl,
      concurrency: 3,
    });
    assert.equal(report.sources[0].pending, 0);
    assert.equal(again.calls.filter((call) => !call.url.endsWith('sitemap.xml')).length, 0);
  } finally {
    await cleanup(cacheDir);
  }
});

test('a failing listing falls back to what is already cached', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const net = fakeNet(AGENTICSKILLS_ROUTES);
    await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: net.fetchImpl, concurrency: 3 });

    const broken = fakeNet({}, { fail: ['https://agenticskills.io/sitemap.xml'] });
    const report = await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: broken.fetchImpl, concurrency: 3 });
    assert.equal(report.sources[0].staleListing, true);
    assert.equal(report.sources[0].listed, 6);
    assert.ok(report.sources[0].error);
  } finally {
    await cleanup(cacheDir);
  }
});

test('one failing page does not lose the rest of the harvest', async () => {
  const cacheDir = await tempDir('harvest');
  const dataDir = await tempDir('data');
  try {
    const net = fakeNet(AGENTICSKILLS_ROUTES, { fail: ['https://agenticskills.io/mcp/linear'] });
    const report = await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: net.fetchImpl, concurrency: 2 });
    assert.equal(report.sources[0].failed, 1);
    assert.equal(report.sources[0].fetched, 5);

    const { manifest } = await buildSnapshot({ cacheDir, outDir: dataDir });
    assert.equal(manifest.counts.total, 6);
    assert.equal(manifest.counts.failed, 1);
    const catalog = JSON.parse(await readFile(join(dataDir, 'catalog.json'), 'utf8'));
    const linear = catalog.items.find((/** @type {any} */ item) => item.id === 'mcp:linear');
    assert.equal(linear.detailState, 'error');
    assert.equal(linear.url, 'https://agenticskills.io/mcp/linear');
  } finally {
    await cleanup(cacheDir);
    await cleanup(dataDir);
  }
});

test('--max-details bounds a run and leaves the rest pending for the next one', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const net = fakeNet(AGENTICSKILLS_ROUTES);
    const report = await harvest({ adapters: adaptersFor(), cacheDir, maxDetails: 2, fetchTextImpl: net.fetchImpl, concurrency: 2 });
    assert.equal(report.sources[0].fetched, 2);

    const store = await HarvestCache.open(cacheDir).then((cache) => cache.load('agenticskills'));
    assert.equal(store.details.size, 2);
  } finally {
    await cleanup(cacheDir);
  }
});

test('a parser upgrade re-reads records written by the old parser', async () => {
  const cacheDir = await tempDir('harvest');
  try {
    const first = fakeNet(AGENTICSKILLS_ROUTES);
    await harvest({ adapters: adaptersFor(), cacheDir, fetchTextImpl: first.fetchImpl, concurrency: 3 });

    const cache = await HarvestCache.open(cacheDir);
    const store = await cache.load('agenticskills');
    const record = store.details.get('skill:generate-lut');
    const current = parserVersionOf(adaptersFor()[0]);
    assert.equal(record?.parserVersion, current);
    await cache.putDetail('agenticskills', { ...record, parserVersion: current - 1 });
    await cache.save(['agenticskills']);

    // Age is irrelevant: an outdated parser forces a full page read, never a 304.
    const second = fakeNet(AGENTICSKILLS_ROUTES);
    const report = await harvest({
      adapters: adaptersFor(),
      cacheDir,
      maxAgeMs: 1e12,
      fetchTextImpl: second.fetchImpl,
      concurrency: 3,
    });
    assert.equal(report.sources[0].pending, 1);
    assert.equal(report.sources[0].fetched, 1);
    const reRead = second.calls.filter((call) => call.url === 'https://agenticskills.io/skills/generate-lut');
    assert.equal(reRead.length, 1);
    assert.equal(reRead[0].conditional, false, 'no conditional headers on a parser upgrade');
  } finally {
    await cleanup(cacheDir);
  }
});

test('previews resolve the first SKILL.md candidate that answers', async () => {
  const routes = {
    ...AGENTICSKILLS_ROUTES,
    'https://raw.githubusercontent.com/kaiyihe699-max/codex-skills/HEAD/generate-lut/SKILL.md': {
      body: '# Generate LUT\n\nTurns a grading request into a .cube file.\n',
    },
  };
  const result = await buildFixtureSnapshot({ routes, previewLimit: 5 });
  try {
    const catalog = JSON.parse(await readFile(join(result.dataDir, 'catalog.json'), 'utf8'));
    const lut = catalog.items.find((/** @type {any} */ item) => item.id === 'skill:generate-lut');
    assert.equal(lut.skillUrl, 'https://raw.githubusercontent.com/kaiyihe699-max/codex-skills/HEAD/generate-lut/SKILL.md');
    assert.match(lut.skillPreview, /^# Generate LUT/);
    assert.equal(result.built.manifest.counts.withPreview, 1);
  } finally {
    await cleanup(result.cacheDir);
    await cleanup(result.dataDir);
  }
});

test('the snapshot publishes shards, a manifest and precompressed variants', async () => {
  const result = await buildFixtureSnapshot();
  try {
    const { manifest } = result.built;
    assert.equal(manifest.schema, 'ai-skill-gallery/v1');
    assert.equal(manifest.counts.total, 6);
    assert.equal(manifest.counts.skill, 3);
    assert.equal(manifest.counts.mcp, 3);
    assert.equal(manifest.counts.withSummary, 6);

    const paths = manifest.files.map((/** @type {any} */ file) => file.path).sort();
    const core = [
      '/v1/catalog.json',
      '/v1/categories.json',
      '/v1/index.json',
      '/v1/mcp.json',
      '/v1/skills.json',
      '/v1/sources/agenticskills.json',
    ];
    for (const path of core) assert.ok(paths.includes(path), `manifest is missing ${path}`);

    // One shard per non-empty category, and nothing else.
    const categories = JSON.parse(await readFile(join(result.dataDir, 'categories.json'), 'utf8'));
    const shards = paths.filter((path) => path.startsWith('/v1/categories/')).sort();
    assert.deepEqual(
      shards,
      categories.categories.map((/** @type {any} */ category) => `/v1/categories/${category.id}.json`).sort(),
    );
    assert.equal(
      categories.categories.reduce((/** @type {number} */ sum, /** @type {any} */ category) => sum + category.items, 0),
      manifest.counts.total,
      'the categories must partition the catalog',
    );

    for (const file of manifest.files) {
      const relative = file.path.replace('/v1/', '');
      const raw = await readFile(join(result.dataDir, relative));
      assert.equal(raw.length, file.bytes);
      // A variant smaller than the source is shipped; a file that would grow is served as-is.
      if (file.br > 0) {
        assert.ok((await stat(join(result.dataDir, `${relative}.br`))).size > 0);
        assert.ok(file.br < file.bytes, `${file.path} brotli should not grow the file`);
      }
      if (file.gz > 0) {
        assert.ok((await stat(join(result.dataDir, `${relative}.gz`))).size > 0);
        assert.ok(file.gz < file.bytes, `${file.path} gzip should not grow the file`);
      }
    }

    const index = JSON.parse(await readFile(join(result.dataDir, 'index.json'), 'utf8'));
    assert.deepEqual(Object.keys(index.items[0]).sort(), ['category', 'detailState', 'id', 'kind', 'name', 'source', 'summary', 'url']);
    for (const entry of index.items) assert.equal(typeof entry.category, 'string');
    const history = await readFile(join(result.dataDir, 'history.jsonl'), 'utf8');
    assert.match(history, new RegExp(manifest.snapshotId));
  } finally {
    await cleanup(result.cacheDir);
    await cleanup(result.dataDir);
  }
});

test('items are sorted by source, kind and name', async () => {
  const result = await buildFixtureSnapshot();
  try {
    const catalog = JSON.parse(await readFile(join(result.dataDir, 'catalog.json'), 'utf8'));
    const keys = catalog.items.map((/** @type {any} */ item) => `${item.kind}/${item.name.toLowerCase()}`);
    assert.deepEqual(keys, [...keys].sort());
  } finally {
    await cleanup(result.cacheDir);
    await cleanup(result.dataDir);
  }
});

test('normalizeItem drops internal fields and refuses broken entries', () => {
  const base = {
    id: 'skill:x',
    kind: /** @type {const} */ ('skill'),
    slug: 'x',
    name: 'X',
    source: /** @type {const} */ ('agenticskills'),
    url: 'https://agenticskills.io/skills/x',
  };
  const detail = {
    summary: '  a   summary  ',
    skillMarkdownUrls: ['https://raw.githubusercontent.com/a/b/HEAD/SKILL.md'],
    detailError: 'boom',
    detailState: /** @type {const} */ ('ready'),
  };
  const normalized = normalizeItem(base, detail);
  assert.equal(normalized?.summary, 'a summary');
  assert.equal(/** @type {any} */ (normalized).skillMarkdownUrls, undefined);
  assert.equal(/** @type {any} */ (normalized).detailError, undefined);
  assert.equal(normalizeItem({ ...base, url: 'file:///etc/passwd' }, undefined), undefined);
  assert.equal(normalizeItem({ ...base, kind: /** @type {any} */ ('plugin') }, undefined), undefined);
  assert.equal(normalizeItem({ ...base, id: '' }, undefined), undefined);
  assert.equal(normalizeItem(base, undefined)?.detailState, 'pending');
});

test('catalog order is codepoint based, so a rebuild is machine independent', async () => {
  const cacheDir = await tempDir('order-cache');
  const dataDir = await tempDir('order-data');
  try {
    // ICU collation (localeCompare) ranks "_references" before "1-3-1"; codepoint order does not.
    // The build, the test above and `npm run verify` all have to agree on one of the two.
    const names = ['_references', '1-3-1', '1-start', '100m-leads'];
    const cache = await HarvestCache.open(cacheDir);
    await cache.setListing('skills.sh', {
      sitemaps: ['https://skills.sh/sitemap.xml'],
      items: names.map((name, index) => ({
        id: `skill:skills.sh/owner/repo/${index}`,
        kind: /** @type {const} */ ('skill'),
        source: /** @type {const} */ ('skills.sh'),
        name,
        slug: name,
        url: `https://skills.sh/owner/repo/${index}`,
      })),
    });
    await cache.save();

    await buildSnapshot({ cacheDir, outDir: dataDir, ttlSeconds: 900 });
    const catalog = JSON.parse(await readFile(join(dataDir, 'catalog.json'), 'utf8'));
    assert.deepEqual(
      catalog.items.map((/** @type {any} */ item) => item.name),
      ['1-3-1', '1-start', '100m-leads', '_references'],
    );
  } finally {
    await cleanup(cacheDir);
    await cleanup(dataDir);
  }
});
