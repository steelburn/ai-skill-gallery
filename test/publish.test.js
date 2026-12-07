import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PUBLISHED_PATHS, publishFromSnapshot } from '../src/publish.js';
import { tempDir } from './helpers.js';

const sha = (/** @type {string} */ text) => createHash('sha256').update(Buffer.from(text)).digest('hex');

/**
 * Write a miniature snapshot: the given files plus a manifest that lists them with real hashes and
 * a `.br`/`.gz` pair, the way `buildSnapshot` does.
 *
 * @param {Record<string, string>} files
 */
async function fakeSnapshot(files) {
  const dir = join(await tempDir(), 'data');
  const entries = [];
  for (const [rel, content] of Object.entries(files)) {
    const path = join(dir, rel);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
    entries.push({ path: `/v1/${rel}`, bytes: Buffer.byteLength(content), br: 120, gz: 140, sha256: sha(content) });
  }
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({ schema: 1, version: 1, snapshot: '20260101T0000Z-test', counts: { items: 3 }, files: entries }, null, 2),
  );
  return dir;
}

/** @param {string} dir */
async function listFiles(dir) {
  /** @type {string[]} */
  const found = [];
  const walk = async (current, prefix = '') => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(current, entry.name), rel);
      else found.push(rel);
    }
  };
  await walk(dir);
  return found.sort();
}

test('publishes the static subset and a manifest that lists exactly what is there', async () => {
  const source = await fakeSnapshot({
    'catalog.json': '{"items":[]}',
    'catalog.json.br': 'binary',
    'index.json': '{"rows":[]}',
    'mcp.json': '{"rows":[]}',
    'categories.json': '{"categories":[]}',
    'categories/design.json': '{"items":[]}',
    'skills.json': '{"rows":[]}',
    'sources/skills.sh.json': '{"rows":[]}',
  });
  const out = join(await tempDir(), 'v1');

  const report = await publishFromSnapshot(source, out);

  assert.deepEqual(await listFiles(out), [
    '.nojekyll',
    'catalog.json',
    'categories.json',
    'categories/design.json',
    'index.json',
    'manifest.json',
    'mcp.json',
  ]);
  assert.equal(report.files, 5, 'only the five client-visible files are copied');
  assert.equal(report.pruned, 0);

  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  assert.deepEqual(
    manifest.files.map((/** @type {{ path: string }} */ file) => file.path).sort(),
    ['/v1/catalog.json', '/v1/categories.json', '/v1/categories/design.json', '/v1/index.json', '/v1/mcp.json'],
  );
  assert.equal(manifest.snapshot, '20260101T0000Z-test');
  assert.equal(manifest.static, true);
  assert.equal(manifest.published.snapshot, '20260101T0000Z-test');
  assert.equal(manifest.published.directory, '/v1', 'the URL prefix, not the path relative to data/');
  assert.equal(manifest.published.files, 5);
  // Every file is raw: Pages compresses per request, so no variant is claimed.
  for (const file of manifest.files) {
    assert.equal(file.br, 0);
    assert.equal(file.gz, 0);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }
  // Item and search paths do not exist in a static tree, so the manifest does not advertise them.
  assert.equal(manifest.paths.item, undefined);
  assert.equal(manifest.paths.search, undefined);
  assert.equal(manifest.paths.category, '/v1/categories/{id}.json');
  assert.equal(manifest.counts.items, 3, 'counts survive, so a client can size its UI');
});

test('a category that disappeared upstream leaves no fetchable shard behind', async () => {
  const source = await fakeSnapshot({ 'catalog.json': '{}', 'index.json': '{}', 'categories/design.json': '{}' });
  const out = join(await tempDir(), 'v1');
  await mkdir(join(out, 'categories'), { recursive: true });
  await writeFile(join(out, 'categories/retired.json'), '{"items":[]}');
  await writeFile(join(out, 'catalog.json'), 'stale');
  await writeFile(join(out, 'CNAME'), 'gallery.example.com');

  const report = await publishFromSnapshot(source, out);

  assert.deepEqual(await listFiles(out), ['.nojekyll', 'CNAME', 'catalog.json', 'categories/design.json', 'index.json', 'manifest.json']);
  assert.equal(report.pruned, 1, 'the retired shard is removed, CNAME is left alone');
  assert.equal(await readFile(join(out, 'catalog.json'), 'utf8'), '{}', 'the stale copy is overwritten');
});

test('refuses to publish a tree whose bytes no longer match the manifest', async () => {
  const source = await fakeSnapshot({ 'catalog.json': '{"items":[]}', 'index.json': '{}' });
  await writeFile(join(source, 'catalog.json'), '{"items":["edited"]}');
  const out = join(await tempDir(), 'v1');

  await assert.rejects(publishFromSnapshot(source, out), /does not match the manifest sha256/);
});

test('refuses the snapshot itself, a repository root and a missing snapshot', async () => {
  const source = await fakeSnapshot({ 'catalog.json': '{}' });
  await assert.rejects(publishFromSnapshot(source, source), /refusing to publish into the snapshot/);

  const repo = join(await tempDir(), 'repo');
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, 'package.json'), '{}');
  await assert.rejects(publishFromSnapshot(source, repo), /refusing to publish into a repository root/);

  const empty = await tempDir();
  await assert.rejects(publishFromSnapshot(empty, join(empty, 'v1')), /run npm run build first/);
});

test('the publish list is exactly what a static client can read', () => {
  // One list, imported by both `buildSnapshot({ publishDir })` and this publisher, so a fresh build
  // and a republish of the same snapshot cannot disagree about the tree.
  const candidates = [
    'catalog.json',
    'index.json',
    'mcp.json',
    'categories.json',
    'categories/web-development.json',
    'categories/nested/deep.json',
    'skills.json',
    'sources/skills.sh.json',
    'catalog.json.br',
    'catalog.json.gz',
    'items/abc.json',
    'manifest.json',
  ];
  assert.deepEqual(
    candidates.filter((file) => PUBLISHED_PATHS.some((pattern) => pattern.test(file))),
    ['catalog.json', 'index.json', 'mcp.json', 'categories.json', 'categories/web-development.json'],
  );
});

test('cleanup keeps the temp tree small', async () => {
  const dir = await tempDir();
  await rm(dir, { recursive: true, force: true });
  assert.equal(await readdir(dir).catch(() => 'gone'), 'gone');
});
