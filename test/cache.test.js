import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HarvestCache } from '../src/cache.js';

/** @returns {Promise<string>} */
const tempDir = () => mkdtemp(join(tmpdir(), 'gallery-cache-'));

/**
 * @param {string} id
 * @returns {any}
 */
const record = (id) => ({
  id,
  url: `https://skills.sh/skills/${id}`,
  fetchedAt: new Date().toISOString(),
  detailHash: `hash-${id}`,
  parserVersion: 2,
  etag: `"${id}"`,
  detail: { name: id, summary: `summary for ${id}`, install: `npx skills add ${id}` },
});

test('flushJournal persists records without a save()', async () => {
  const dir = await tempDir();
  try {
    const cache = await HarvestCache.open(dir);
    await cache.load('skills.sh');
    // A harvest that is killed never reaches save(); the periodic flush is all that reaches disk.
    await cache.putDetail('skills.sh', record('alpha'));
    await cache.putDetail('skills.sh', record('beta'));
    assert.equal(await cache.flushJournal(), 2);

    const reopened = await HarvestCache.open(dir);
    const store = await reopened.load('skills.sh');
    assert.deepEqual([...store.details.keys()].sort(), ['alpha', 'beta']);
    assert.equal(store.details.get('alpha')?.detail.summary, 'summary for alpha');
    assert.equal(store.details.get('beta')?.parserVersion, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a flush is a checkpoint, not a rewrite: earlier listing survives', async () => {
  const dir = await tempDir();
  try {
    const cache = await HarvestCache.open(dir);
    await cache.setListing('skills.sh', { items: [{ id: 'alpha', kind: 'skill', name: 'alpha' }], sitemaps: ['s.xml'] });
    await cache.putDetail('skills.sh', record('alpha'));
    await cache.save();
    assert.equal(await cache.flushJournal(), 0, 'save() drops the records it already wrote');

    const reopened = await HarvestCache.open(dir);
    const store = await reopened.load('skills.sh');
    assert.equal(store.items.length, 1);
    assert.deepEqual([...store.details.keys()], ['alpha']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a line torn by a hard kill is skipped and does not swallow the next batch', async () => {
  const dir = await tempDir();
  try {
    const cache = await HarvestCache.open(dir);
    await cache.setListing('skills.sh', { items: [], sitemaps: [] });
    await cache.putDetail('skills.sh', record('alpha'));
    await cache.save();

    // Simulate a process killed mid-append: half a JSON line, no trailing newline.
    const path = join(dir, 'skills.sh.jsonl');
    const before = await readFile(path, 'utf8');
    await appendFile(path, '{"type":"detail","id":"torn","url":"https://skills.sh/sk', 'utf8');

    const reopened = await HarvestCache.open(dir);
    const store = await reopened.load('skills.sh');
    assert.deepEqual([...store.details.keys()], ['alpha'], 'the torn record is dropped, the rest survive');

    // The next flush must not glue its first record onto the torn line.
    await reopened.putDetail('skills.sh', record('beta'));
    await reopened.flushJournal();

    const third = await HarvestCache.open(dir);
    const again = await third.load('skills.sh');
    assert.deepEqual([...again.details.keys()].sort(), ['alpha', 'beta']);
    assert.ok((await readFile(path, 'utf8')).length > before.length);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('flushing twice does not duplicate records', async () => {
  const dir = await tempDir();
  try {
    const cache = await HarvestCache.open(dir);
    await cache.putDetail('skills.sh', record('alpha'));
    await cache.flushJournal();
    await cache.flushJournal();
    await cache.save();
    await cache.flushJournal();

    const raw = await readFile(join(dir, 'skills.sh.jsonl'), 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim());
    assert.equal(lines.filter((line) => line.includes('"alpha"')).length, 1);

    const reopened = await HarvestCache.open(dir);
    assert.equal((await reopened.load('skills.sh')).details.size, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
