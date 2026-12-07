/**
 * Snapshot builder: cache -> the files a client downloads.
 *
 * The output is immutable. Every file is written once, hashed, and pre-compressed (brotli + gzip)
 * so the server can answer with bytes it never has to compress at request time. A refresh writes
 * a new snapshot id; it never rewrites files from a previous one.
 *
 * @typedef {import('./types.js').CatalogItem} CatalogItem
 * @typedef {import('./types.js').Kind} Kind
 * @typedef {import('./lib/logger.js').Logger} Logger
 */

import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { HarvestCache } from './cache.js';
import { CATEGORIES, OTHER_ID, canonicalCategoryId, categorize, categoryLabel } from './lib/categorize.js';
import { fingerprint } from './lib/ids.js';
import { PUBLISHED_PATHS } from './publish.js';

export const SCHEMA = 'ai-skill-gallery/v1';

const SUMMARY_MAX = 240;
const DESCRIPTION_MAX = 1200;

/** Fields that only matter inside the harvest and would bloat every download. */
const INTERNAL_FIELDS = ['skillMarkdownUrls', 'skillMarkdownUrlsMore', 'detailError', 'detailFetchedAt', 'firstSeenAt', 'lastSeenAt'];

/**
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string | undefined}
 */
function text(value, max = 0) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return undefined;
  return max > 0 && trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}\u2026` : trimmed;
}

/**
 * Keep a long description readable across paragraphs but never lose the block structure.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
function longText(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!trimmed) return undefined;
  return trimmed.length > DESCRIPTION_MAX ? `${trimmed.slice(0, DESCRIPTION_MAX - 1).trimEnd()}\u2026` : trimmed;
}

/**
 * Merge the listed item with whatever the harvest learned from its page, drop internal fields and
 * refuse anything that would break a client (missing id, non-http url, unknown kind).
 *
 * @param {CatalogItem} item
 * @param {Partial<CatalogItem> | undefined} detail
 * @returns {CatalogItem | undefined}
 */
export function normalizeItem(item, detail) {
  const kind = item.kind === 'mcp' ? 'mcp' : item.kind === 'skill' ? 'skill' : undefined;
  if (!kind) return undefined;
  const id = text(item.id);
  const slug = text(item.slug);
  const url = text(item.url);
  const source = item.source;
  if (!id || !slug || !url || !/^https?:\/\//i.test(url) || !source) return undefined;

  const merged = { ...item, ...(detail ?? {}) };
  for (const field of INTERNAL_FIELDS) delete (/** @type {Record<string, unknown>} */ (merged)[field]);

  /** @type {CatalogItem} */
  const output = {
    id,
    kind,
    slug,
    name: text(merged.name) ?? text(item.slug) ?? id,
    url,
    source,
    ...(text(merged.summary, SUMMARY_MAX) ? { summary: text(merged.summary, SUMMARY_MAX) } : {}),
    ...(longText(merged.description) ? { description: longText(merged.description) } : {}),
    ...(text(merged.author) ? { author: text(merged.author) } : {}),
    ...(text(merged.repo) ? { repo: text(merged.repo) } : {}),
    ...(text(merged.installCommand) ? { installCommand: text(merged.installCommand) } : {}),
    ...(Array.isArray(merged.commands) && merged.commands.length
      ? { commands: merged.commands.filter((command) => typeof command === 'string').slice(0, 6) }
      : {}),
    ...(text(merged.skillName) ? { skillName: text(merged.skillName) } : {}),
    ...(text(merged.skillPath) ? { skillPath: text(merged.skillPath) } : {}),
    ...(Array.isArray(merged.skillFiles) && merged.skillFiles.length
      ? { skillFiles: merged.skillFiles.filter((path) => typeof path === 'string').slice(0, 24) }
      : {}),
    ...(merged.pack === true ? { pack: true } : {}),
    ...(text(merged.skillUrl) ? { skillUrl: text(merged.skillUrl) } : {}),
    ...(text(merged.skillPreview) ? { skillPreview: text(merged.skillPreview) } : {}),
    ...(merged.mcp && typeof merged.mcp === 'object' ? { mcp: merged.mcp } : {}),
    ...(Array.isArray(merged.tags) && merged.tags.length
      ? { tags: merged.tags.filter((tag) => typeof tag === 'string').slice(0, 8) }
      : {}),
    ...(text(merged.category) ? { sourceCategory: text(merged.category)?.toLowerCase() } : {}),
    detailState: detail ? (merged.detailState ?? 'ready') : 'pending',
  };
  // Computed last: it reads the normalised fields (trimmed name, capped summary) back off `output`
  // rather than the raw cache record, so the derivation sees exactly what a client will see.
  output.category = categoryOf(output, merged);
  if (merged.detailFetchedAt) output.detailFetchedAt = merged.detailFetchedAt;
  return output;
}

/**
 * One category per item, always present.
 *
 * The source wins when it states one (`agenticskills.io` prints a `/category/<slug>` breadcrumb),
 * folded through `CATEGORY_ALIASES` because the source retired half of its slugs and now 404s
 * them; anything else — every `skills.sh` item, and agenticskills entries filed under a retired
 * slug with no successor or under the `official` badge — is classified by `lib/categorize.js`.
 * A slug outside the browsable taxonomy is never trusted, because the UI filter list is built from
 * the taxonomy; what the page printed is kept as `sourceCategory` instead.
 *
 * @param {CatalogItem} item
 * @param {Record<string, unknown>} merged
 * @returns {string}
 */
function categoryOf(item, merged) {
  const stated = canonicalCategoryId(text(merged.category) ?? '');
  if (stated) return stated;
  return categorize({
    name: item.name,
    slug: item.slug,
    repo: item.repo,
    summary: item.summary,
    description: item.description,
    tags: item.tags,
  }).id;
}

/**
 * Sort key for the catalog order: `source/kind/name` lowercased.
 *
 * Deliberately not `localeCompare`: ICU collation treats punctuation as a weak difference, so
 * `_references` sorted before `1-3-1`, and the exact order can shift between Node/ICU builds. Plain
 * codepoint order keeps a rebuild of the same cache byte-identical. `verify` reuses this key to
 * check the order, so the two can never drift apart again.
 *
 * @param {{ source?: string, kind?: string, name?: string }} item
 */
export function sortKey(item) {
  return `${item.source ?? ''}/${item.kind ?? ''}/${(item.name ?? '').toLowerCase()}`;
}

/**
 * @param {CatalogItem} a
 * @param {CatalogItem} b
 */
function compareItems(a, b) {
  const left = sortKey(a);
  const right = sortKey(b);
  if (left !== right) return left < right ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * @param {CatalogItem[]} items
 * @returns {{ id: string, kind: Kind, name: string, source: string, summary?: string, url: string, category: string, detailState: string }[]}
 */
export function projectIndex(items) {
  return items.map((item) => ({
    id: item.id,
    kind: item.kind,
    name: item.name,
    source: item.source,
    ...(item.summary ? { summary: item.summary } : {}),
    url: item.url,
    category: item.category ?? OTHER_ID,
    detailState: item.detailState ?? 'pending',
  }));
}

/**
 * @param {string} path
 * @param {string} content
 * @returns {Promise<{ path: string, bytes: number, br: number, gz: number, sha256: string }>}
 */
async function writeArtifact(path, content) {
  const buffer = Buffer.from(content, 'utf8');
  const brotli = brotliCompressSync(buffer, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.length },
  });
  const gzip = gzipSync(buffer, { level: 9 });
  // A tiny file — a category shard with a handful of rows — can compress *larger* than it started.
  // Writing that variant would make the client download more, not less, so it is skipped and the
  // manifest reports its size as 0.
  const brotliVariant = brotli.length < buffer.length ? brotli : undefined;
  const gzipVariant = gzip.length < buffer.length ? gzip : undefined;
  await mkdir(dirname(path), { recursive: true });
  for (const [target, payload] of [
    [path, buffer],
    ...(brotliVariant ? [[`${path}.br`, brotliVariant]] : []),
    ...(gzipVariant ? [[`${path}.gz`, gzipVariant]] : []),
  ]) {
    const temp = `${target}.tmp`;
    await writeFile(temp, payload);
    await rename(temp, target);
  }
  // A variant skipped above may still be on disk from an earlier build (the same shard grew or
  // changed size). Leaving it there would let a client pick up bytes the manifest does not list,
  // so the guard is an unlink, not a warning.
  for (const skipped of [
    ...(brotliVariant ? [] : [`${path}.br`]),
    ...(gzipVariant ? [] : [`${path}.gz`]),
  ]) {
    await rm(skipped, { force: true });
  }
  return {
    path,
    bytes: buffer.length,
    br: brotliVariant?.length ?? 0,
    gz: gzipVariant?.length ?? 0,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

/**
 * @param {{ join: (...parts: string[]) => string }} _path
 * @returns {string}
 */
function snapshotStamp(date) {
  const iso = date.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}T${iso.slice(11, 16).replace(':', '')}Z`;
}

/**
 * @typedef {object} BuildOptions
 * @property {string} cacheDir
 * @property {string} outDir
 * @property {string} [publishDir]  also write the static subset (see `publishSnapshot`) here
 * @property {string[]} [sources]     restrict to these sources
 * @property {number} [ttlSeconds]    suggested client revalidation interval
 * @property {Date} [now]
 * @property {Logger} [log]
 */

/**
 * @param {BuildOptions} options
 * @returns {Promise<{ manifest: any, report: { total: number, byKind: Record<string, number>, bySource: Record<string, number>, skipped: number, outDir: string, published: { dir: string, files: number, bytes: number, pruned: number } | null } }>}
 */
export async function buildSnapshot(options) {
  const { cacheDir, outDir, publishDir, ttlSeconds = 900, now = new Date(), log } = options;
  const cache = await HarvestCache.open(cacheDir);
  const sourceIds = options.sources?.length ? options.sources : undefined;

  /** @type {CatalogItem[]} */
  const items = [];
  /** @type {any[]} */
  const sourceReports = [];
  /** Categories the source itself assigned to at least one item, for `verify` and the manifest. */
  const categoryUpstream = new Set();
  let skipped = 0;

  for (const sourceId of sourceIds ?? (await listCachedSources(cacheDir))) {
    const store = await cache.load(sourceId);
    let missing = 0;
    let errored = 0;
    for (const item of store.items) {
      const record = store.details.get(item.id);
      if (record?.detail.detailState === 'error') errored += 1;
      if (!record) missing += 1;
      const normalized = normalizeItem(item, record?.detail);
      if (!normalized) {
        skipped += 1;
        continue;
      }
      // `record.detail.category` is what the page printed, before `normalizeItem` fell back to the
      // derived classifier — that is how `categories.json` marks a category as source-provided.
      const stated = canonicalCategoryId(record?.detail?.category ?? '');
      if (stated) categoryUpstream.add(stated);
      items.push(normalized);
    }
    sourceReports.push({
      sourceId,
      listedAt: store.listedAt ?? null,
      items: store.items.length,
      details: store.details.size,
      pending: missing,
      failed: errored,
    });
  }

  items.sort(compareItems);
  const seen = new Set();
  const unique = items.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  skipped += items.length - unique.length;

  const skills = unique.filter((item) => item.kind === 'skill');
  const mcp = unique.filter((item) => item.kind === 'mcp');

  const catalog = JSON.stringify({ schema: SCHEMA, items: unique });
  const snapshotId = `${snapshotStamp(now)}-${fingerprint(catalog, 8)}`;
  const generatedAt = now.toISOString();

  const artifacts = [];
  artifacts.push(await writeArtifact(join(outDir, 'catalog.json'), catalog));
  const index = projectIndex(unique);
  artifacts.push(await writeArtifact(join(outDir, 'index.json'), JSON.stringify({ schema: SCHEMA, items: index })));
  artifacts.push(await writeArtifact(join(outDir, 'skills.json'), JSON.stringify({ schema: SCHEMA, kind: 'skill', items: skills })));
  artifacts.push(await writeArtifact(join(outDir, 'mcp.json'), JSON.stringify({ schema: SCHEMA, kind: 'mcp', items: mcp })));
  for (const source of new Set(unique.map((item) => item.source))) {
    const subset = unique.filter((item) => item.source === source);
    artifacts.push(
      await writeArtifact(join(outDir, 'sources', `${source.replace(/[^a-z0-9._-]/gi, '_')}.json`), JSON.stringify({ schema: SCHEMA, source, items: subset })),
    );
  }

  // Category index. One item belongs to exactly one category, so the per-category counts add up to
  // `counts.total` — a property `verify` re-checks. The index entries are the same projection a
  // list row needs, which lets a client paint "Testing & QA" without downloading the catalog.
  /** @type {Map<string, typeof index>} */
  const byCategory = new Map();
  for (const entry of index) {
    const bucket = byCategory.get(entry.category);
    if (bucket) bucket.push(entry);
    else byCategory.set(entry.category, [entry]);
  }
  const categorySummary = CATEGORIES.map((category) => ({
    id: category.id,
    label: category.label,
    items: byCategory.get(category.id)?.length ?? 0,
    skills: byCategory.get(category.id)?.filter((entry) => entry.kind === 'skill').length ?? 0,
    mcp: byCategory.get(category.id)?.filter((entry) => entry.kind === 'mcp').length ?? 0,
    upstream: categoryUpstream.has(category.id),
  }))
    .concat([
      {
        id: OTHER_ID,
        label: categoryLabel(OTHER_ID),
        items: byCategory.get(OTHER_ID)?.length ?? 0,
        skills: byCategory.get(OTHER_ID)?.filter((entry) => entry.kind === 'skill').length ?? 0,
        mcp: byCategory.get(OTHER_ID)?.filter((entry) => entry.kind === 'mcp').length ?? 0,
        upstream: false,
      },
    ])
    .filter((category) => category.items > 0 || category.id !== OTHER_ID)
    .sort((a, b) => b.items - a.items || (a.id < b.id ? -1 : 1));

  artifacts.push(
    await writeArtifact(
      join(outDir, 'categories.json'),
      JSON.stringify({ schema: SCHEMA, total: unique.length, categories: categorySummary }),
    ),
  );
  for (const category of categorySummary) {
    const subset = byCategory.get(category.id) ?? [];
    artifacts.push(
      await writeArtifact(
        join(outDir, 'categories', `${category.id}.json`),
        JSON.stringify({ schema: SCHEMA, category: category.id, label: category.label, total: subset.length, items: subset }),
      ),
    );
  }

  const counts = {
    total: unique.length,
    skill: skills.length,
    mcp: mcp.length,
    withSummary: unique.filter((item) => item.summary).length,
    withInstall: unique.filter((item) => item.installCommand || item.mcp).length,
    withPreview: unique.filter((item) => item.skillPreview).length,
    pending: unique.filter((item) => item.detailState === 'pending').length,
    failed: unique.filter((item) => item.detailState === 'error').length,
    byCategory: Object.fromEntries(categorySummary.map((category) => [category.id, category.items])),
    // How many items carry a category the source itself stated (the rest were derived here).
    withSourceCategory: unique.filter((item) => item.sourceCategory).length,
  };

  const relative = (/** @type {string} */ absolutePath) => absolutePath.slice(outDir.length).replace(/\\/g, '/').replace(/^\/+/, '');
  const manifest = {
    schema: SCHEMA,
    schemaVersion: 1,
    snapshotId,
    generatedAt,
    etag: `"${fingerprint(`${snapshotId}:${catalog}`, 40)}"`,
    ttlSeconds,
    counts,
    sources: sourceReports,
    paths: {
      self: '/v1/manifest.json',
      catalog: '/v1/catalog.json',
      index: '/v1/index.json',
      skills: '/v1/skills.json',
      mcp: '/v1/mcp.json',
      categories: '/v1/categories.json',
      category: '/v1/categories/{category}.json',
      source: '/v1/sources/{source}.json',
      item: '/v1/items/{id}.json',
      search: '/v1/search?q={query}&category=&kind=&source=&limit=',
    },
    files: artifacts.map((artifact) => ({ path: `/v1/${relative(artifact.path)}`, bytes: artifact.bytes, br: artifact.br, gz: artifact.gz, sha256: artifact.sha256 })),
  };
  const manifestArtifact = await writeArtifact(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  await appendHistory(outDir, { snapshotId, generatedAt, counts, sources: sourceReports });

  const published = publishDir ? await publishSnapshot(outDir, resolve(publishDir), artifacts, manifest, log) : null;

  log?.info('snapshot built', { snapshotId, total: counts.total, pending: counts.pending, catalogBytes: artifacts[0].bytes, catalogBr: artifacts[0].br, manifestBytes: manifestArtifact.bytes });
  return {
    manifest,
    report: {
      total: unique.length,
      byKind: { skill: skills.length, mcp: mcp.length },
      bySource: Object.fromEntries(sourceReports.map((source) => [source.sourceId, source.items])),
      skipped,
      outDir,
      published,
    },
  };
}

/**
 * The subset that is committed to git and served by a static origin (GitHub Pages).
 *
 * Left out on purpose:
 *
 *   - the `.br`/`.gz` siblings. A static host compresses per request, so the variants cost a third
 *     of the repository for bytes nobody downloads.
 *   - `skills.json` and `sources/<source>.json`. Both are projections of `catalog.json` that a
 *     static client can apply itself, and together they are larger than the catalog.
 *
 * What is left is what a read-only client cannot derive: the catalog with the long fields, the
 * light index, the MCP shard and the category index with its shards. ~34 MiB instead of ~110 MiB.
 *
 * The tree gets its own `manifest.json` listing exactly the files it contains, so `npm run verify`
 * and a client's integrity check work against the published tree unchanged.
 */
/**
 * @param {string} outDir
 * @param {string} publishDir
 * @param {{ path: string, bytes: number, br: number, gz: number, sha256: string }[]} artifacts
 * @param {any} manifest
 * @param {import('./lib/logger.js').Logger} [log]
 */
async function publishSnapshot(outDir, publishDir, artifacts, manifest, log) {
  if (publishDir === resolve(outDir)) throw new Error('--publish must not point at the snapshot directory itself');
  if (await exists(join(publishDir, '.git'))) throw new Error(`refusing to publish into ${publishDir}: it is a repository root`);

  const relativeOf = (/** @type {string} */ absolutePath) =>
    absolutePath.slice(resolve(outDir).length).replace(/\\/g, '/').replace(/^\/+/, '');

  const selected = artifacts.filter((artifact) => PUBLISHED_PATHS.some((pattern) => pattern.test(relativeOf(artifact.path))));
  const wanted = new Set(selected.map((artifact) => relativeOf(artifact.path)));

  for (const artifact of selected) {
    const relative = relativeOf(artifact.path);
    const target = join(publishDir, relative);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(artifact.path, target);
  }

  // A category that disappeared would otherwise leave its shard in the tree forever, where a
  // client can still fetch it and see items the catalog no longer has.
  const pruned = await prune(publishDir, wanted);

  const publishedManifest = {
    ...manifest,
    published: {
      root: '/v1',
      static: true,
      files: selected.length,
      note: 'raw files only: no .br/.gz siblings, no skills.json / sources/*.json projections',
    },
    files: selected.map((artifact) => ({
      path: `/v1/${relativeOf(artifact.path)}`,
      bytes: artifact.bytes,
      br: 0,
      gz: 0,
      sha256: artifact.sha256,
    })),
  };
  await writeFile(join(publishDir, 'manifest.json'), `${JSON.stringify(publishedManifest, null, 2)}\n`, 'utf8');

  const bytes = selected.reduce((sum, artifact) => sum + artifact.bytes, 0);
  log?.info('published static tree', { dir: publishDir, files: selected.length, bytes, pruned });
  return { dir: publishDir, files: selected.length, bytes, pruned };
}

/**
 * Delete every file in `dir` that is not one of `keep` (recursively). Only used on a generated
 * tree, and only after `publishSnapshot` has refused to touch a repository root.
 *
 * @param {string} dir
 * @param {Set<string>} keep
 * @returns {Promise<number>} how many files were removed
 */
async function prune(dir, keep) {
  let removed = 0;
  /** @param {string} current @param {string} prefix */
  const walk = async (current, prefix) => {
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute, relative);
        continue;
      }
      if (keep.has(relative) || relative === 'manifest.json') continue;
      await rm(absolute, { force: true });
      removed += 1;
    }
  };
  await walk(dir, '');
  return removed;
}

/**
 * Small local helper: does this path exist? `stat` throws for a missing file, which is the answer.
 *
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} cacheDir
 * @returns {Promise<string[]>}
 */
async function listCachedSources(cacheDir) {
  const { readdir } = await import('node:fs/promises');
  try {
    const entries = await readdir(cacheDir);
    return entries.filter((entry) => entry.endsWith('.jsonl')).map((entry) => entry.replace(/\.jsonl$/, '')).sort();
  } catch {
    return [];
  }
}

/**
 * Append-only audit trail of published snapshots (`data/history.jsonl`).
 *
 * @param {string} outDir
 * @param {Record<string, unknown>} entry
 */
async function appendHistory(outDir, entry) {
  const path = join(outDir, 'history.jsonl');
  let previous = '';
  try {
    previous = await readFile(path, 'utf8');
  } catch {
    previous = '';
  }
  const lines = previous.split('\n').filter(Boolean);
  const last = lines.at(-1);
  if (last) {
    try {
      const parsed = JSON.parse(last);
      if (parsed.snapshotId === entry.snapshotId) return;
    } catch {
      // A corrupt last line is simply replaced by the new one.
    }
  }
  await writeFile(path, `${[...lines, JSON.stringify(entry)].join('\n')}\n`, 'utf8');
}
