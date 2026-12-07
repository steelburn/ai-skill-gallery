/**
 * Publishing a snapshot that was already built and verified.
 *
 * `buildSnapshot({ publishDir })` can republish as part of a build, but a build re-reads the whole
 * cache and brotli-compresses ~30 MiB, which takes minutes. Publishing is the step that changes
 * what beeCode downloads, so it is kept separate and seconds long:
 *
 *     npm run build && npm run verify     # data/ is now a verified snapshot
 *     npm run publish:snapshot            # copy the static subset into v1/ and commit that
 *
 * The published tree is a subset of `data/` (~34 MiB instead of ~110 MiB):
 *   - the precompressed `.br`/`.gz` siblings are dropped, GitHub Pages compresses per request,
 *   - `skills.json` and `sources/*.json` are dropped, both are projections of `catalog.json`.
 * Everything a read-only client cannot derive is kept: catalog, index, mcp, categories + shards.
 *
 * Every copied file is re-hashed and compared with the manifest, so an unverified or edited tree
 * cannot be published by accident. The tree gets its own `manifest.json` listing exactly the files
 * it contains, so `npm run verify -- --data v1` and a client's integrity check work unchanged.
 */

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';

/**
 * What is published. The single source of truth: `buildSnapshot({ publishDir })` imports this list
 * too, so a fresh build and `npm run publish:snapshot` cannot disagree about the tree.
 */
export const PUBLISHED_PATHS = [
  /^catalog\.json$/,
  /^index\.json$/,
  /^mcp\.json$/,
  /^categories\.json$/,
  /^categories\/[a-z0-9-]+\.json$/,
];

/** Files the publisher writes itself but does not copy. */
const GENERATED = new Set(['manifest.json', '.nojekyll']);

/** Files a user may keep in the tree without them being pruned as stale. */
const UNMANAGED = new Set(['CNAME', 'README.md', '.gitkeep']);

/**
 * Copy the published subset of an existing snapshot into a static directory, prune what is stale
 * and write a manifest for exactly the files that are there.
 *
 * @param {string} outDir       snapshot directory to read (`data/`)
 * @param {string} publishDir   static directory to write (`v1/`)
 * @param {{ log?: { info: Function, warn?: Function } }} [options]
 * @returns {Promise<{ dir: string, files: number, bytes: number, pruned: number }>}
 */
export async function publishFromSnapshot(outDir, publishDir, options = {}) {
  const source = resolve(outDir);
  const target = resolve(publishDir);
  const log = options.log;

  if (source === target) {
    throw new Error(`refusing to publish into the snapshot itself (${target})`);
  }
  if ((await exists(join(target, 'package.json'))) || (await exists(join(target, '.git')))) {
    throw new Error(`refusing to publish into a repository root (${target}); use a subdirectory such as v1`);
  }
  if ((await exists(target)) && !(await isDirectory(target))) {
    throw new Error(`publish target is a file, not a directory: ${target}`);
  }
  if (!(await exists(join(source, 'manifest.json')))) {
    throw new Error(`no snapshot manifest at ${join(source, 'manifest.json')}; run npm run build first`);
  }

  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  const entries = (Array.isArray(manifest.files) ? manifest.files : [])
    .map((file) => ({ ...file, rel: String(file.path ?? '').replace(/^\/?v1\//, '').replace(/^\//, '') }))
    .filter((file) => PUBLISHED_PATHS.some((pattern) => pattern.test(file.rel)));
  if (entries.length === 0) {
    throw new Error(`no publishable files listed in ${join(source, 'manifest.json')}`);
  }

  /** @type {Array<{ path: string, bytes: number, br: number, gz: number, sha256: string }>} */
  const files = [];
  let bytes = 0;

  for (const entry of entries) {
    const from = join(source, entry.rel);
    const buffer = await readFile(from);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    if (entry.sha256 && entry.sha256 !== sha256) {
      throw new Error(`${entry.rel} does not match the manifest sha256; run npm run verify`);
    }
    const to = join(target, entry.rel);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, buffer);
    files.push({ path: `/v1/${entry.rel}`, bytes: buffer.byteLength, br: 0, gz: 0, sha256 });
    bytes += buffer.byteLength;
    log?.info?.('publish:file', { path: entry.rel, bytes: buffer.byteLength });
  }

  const marker = join(target, '.nojekyll');
  await writeFile(marker, '');

  const published = {
    ...manifest,
    // The published files are immutable per snapshot, but a client may still revalidate them.
    files,
    // No per-item files and no search endpoint: a static tree is read through the catalog/index.
    paths: {
      manifest: '/v1/manifest.json',
      catalog: '/v1/catalog.json',
      index: '/v1/index.json',
      mcp: '/v1/mcp.json',
      categories: '/v1/categories.json',
      category: '/v1/categories/{id}.json',
    },
    static: true,
    published: {
      directory: relative(source, target).split('\\').join('/') || basename(target),
      snapshot: manifest.snapshot ?? manifest.snapshotId ?? manifest.id ?? null,
      generatedAt: new Date().toISOString(),
      files: files.length,
      bytes,
    },
  };
  await writeFile(join(target, 'manifest.json'), `${JSON.stringify(published, null, 2)}\n`);

  const pruned = await pruneStale(target, new Set([...files.map((file) => file.path.replace(/^\/v1\//, '')), ...GENERATED, ...UNMANAGED]));
  if (pruned > 0) log?.info?.('publish:pruned', { files: pruned });
  log?.info?.('publish:done', { dir: target, files: files.length, bytes, pruned });

  return { dir: target, files: files.length, bytes, pruned };
}

/**
 * Delete everything in the published tree that this run did not put there. A category that no
 * longer exists upstream must not leave a fetchable shard behind.
 *
 * @param {string} dir
 * @param {Set<string>} keep  relative paths (forward slashes) to leave alone
 * @returns {Promise<number>}
 */
async function pruneStale(dir, keep) {
  let removed = 0;
  const walk = async (/** @type {string} */ current, /** @type {string} */ prefix) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute, rel);
        continue;
      }
      if (keep.has(rel)) continue;
      await rm(absolute, { force: true });
      removed += 1;
    }
  };
  await walk(dir, '');
  return removed;
}

/** @returns {Promise<boolean>} */
async function exists(/** @type {string} */ path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<boolean>} */
async function isDirectory(/** @type {string} */ path) {
  return (await stat(path)).isDirectory();
}

// `copyFile` is kept imported for the streaming path a future snapshot size may need.
void copyFile;
