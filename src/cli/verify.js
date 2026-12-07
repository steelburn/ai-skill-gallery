#!/usr/bin/env node
/**
 * `npm run verify` — structural checks on a built snapshot, the last gate before publishing.
 *
 * It re-hashes every artifact, re-counts the catalog, and refuses anything that would make a
 * client fail at runtime (duplicate ids, non-http urls, missing names, an id that does not
 * round-trip through the item route).
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { boolFlag, HELP, parseArgs, stringFlag } from '../lib/args.js';
import { OTHER_ID, isCategoryId } from '../lib/categorize.js';
import { decodeId, encodeId } from '../lib/ids.js';
import { sortKey } from '../catalog.js';

const { flags } = parseArgs(process.argv.slice(2));
if (flags.help) {
  process.stdout.write(HELP.verify);
  process.exit(0);
}

const dataDir = resolve(stringFlag(flags, 'data', 'data'));
/** @type {string[]} */
const errors = [];
/** @type {string[]} */
const warnings = [];

/**
 * The category index is a second view of the same items, so it must agree with them exactly: the
 * counts in `categories.json` add up to the catalog total, every shard matches its own count, and
 * no item wears a category the shard list does not know.
 *
 * @param {number} total
 * @param {Map<string, number>} counts
 */
async function verifyCategories(total, counts) {
  const body = await read(join(dataDir, 'categories.json'));
  if (!body) {
    error('categories.json is missing');
    return;
  }
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    error('categories.json is not valid JSON');
    return;
  }
  const listed = Array.isArray(parsed?.categories) ? parsed.categories : [];
  if (!listed.length) {
    error('categories.json lists no categories');
    return;
  }

  let sum = 0;
  /** @type {Set<string>} */
  const seen = new Set();
  for (const category of listed) {
    const id = category?.id;
    if (typeof id !== 'string' || !isCategoryId(id)) {
      error(`categories.json lists an unknown category "${id}"`);
      continue;
    }
    if (seen.has(id)) error(`categories.json lists "${id}" twice`);
    seen.add(id);
    const claimed = Number(category.items) || 0;
    const counted = counts.get(id) ?? 0;
    sum += claimed;
    if (claimed !== counted) error(`categories.json claims ${claimed} items in "${id}", the catalog has ${counted}`);

    const shard = await read(join(dataDir, 'categories', `${id}.json`));
    if (!shard) {
      error(`categories/${id}.json is missing`);
      continue;
    }
    try {
      const view = JSON.parse(shard.toString('utf8'));
      if (view.total !== counted) error(`categories/${id}.json total ${view.total} != ${counted}`);
      if ((view.items?.length ?? 0) !== counted) error(`categories/${id}.json holds ${view.items?.length ?? 0} rows, expected ${counted}`);
      const stray = (view.items ?? []).find((entry) => entry?.category !== id);
      if (stray) error(`categories/${id}.json contains ${stray.id} filed under "${stray.category}"`);
    } catch {
      error(`categories/${id}.json is not valid JSON`);
    }
  }

  if (sum !== total) error(`category counts add up to ${sum}, catalog total is ${total}`);
  for (const id of counts.keys()) if (!seen.has(id)) error(`category "${id}" is used by items but missing from categories.json`);
  if (manifest?.counts?.byCategory) {
    for (const [id, count] of Object.entries(manifest.counts.byCategory)) {
      if ((counts.get(id) ?? 0) !== count) error(`manifest counts.byCategory.${id} ${count} != ${counts.get(id) ?? 0}`);
    }
  } else {
    warn('manifest counts.byCategory is missing');
  }
  const other = counts.get(OTHER_ID) ?? 0;
  if (total && other / total > 0.15) warn(`${((other / total) * 100).toFixed(1)}% of items landed in "other"`);
  if (!seen.has(OTHER_ID) && other) error('"other" is used by items but not listed');
}

/** @param {string} message */
const error = (message) => errors.push(message);
/** @param {string} message */
const warn = (message) => warnings.push(message);

/**
 * @param {string} path
 * @returns {Promise<Buffer | undefined>}
 */
async function read(path) {
  try {
    return await readFile(path);
  } catch {
    return undefined;
  }
}

/** @type {any} */
let manifest;
try {
  manifest = JSON.parse((await read(join(dataDir, 'manifest.json')))?.toString('utf8') ?? 'null');
} catch (cause) {
  error(`manifest.json is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`);
}

const report = {
  dataDir,
  snapshotId: manifest?.snapshotId ?? null,
  generatedAt: manifest?.generatedAt ?? null,
  counts: manifest?.counts ?? null,
  files: /** @type {{ path: string, bytes: number, br: number, verified: boolean }[]} */ ([]),
  errors,
  warnings,
};

if (manifest) {
  if (manifest.schema !== 'ai-skill-gallery/v1') error(`unexpected schema "${manifest.schema}"`);
  if (!manifest.snapshotId) error('manifest has no snapshotId');
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) error('manifest lists no files');

  for (const file of manifest.files ?? []) {
    const relative = String(file.path).replace(/^\/v1\//, '');
    const body = await read(join(dataDir, relative));
    if (!body) {
      error(`${file.path} is missing from disk`);
      continue;
    }
    const sha256 = createHash('sha256').update(body).digest('hex');
    if (sha256 !== file.sha256) error(`${file.path} sha256 mismatch (manifest ${String(file.sha256).slice(0, 12)}, file ${sha256.slice(0, 12)})`);
    if (body.length !== file.bytes) error(`${file.path} size mismatch (manifest ${file.bytes}, file ${body.length})`);
    for (const variant of /** @type {const} */ (['br', 'gz'])) {
      const compressed = await read(join(dataDir, `${relative}.${variant}`));
      const promised = file[variant];
      if (!promised) {
        // The builder records a variant as `0` when compressing made the file *bigger* (a category
        // shard with a few rows) and deliberately does not write it. Missing is then correct; a
        // file on disk would be bytes the manifest does not describe.
        if (compressed) error(`${file.path}.${variant} is on disk but the manifest lists no ${variant} variant`);
        continue;
      }
      if (!compressed) warn(`${file.path}.${variant} is missing (the server will compress per request)`);
      else if (compressed.length >= body.length) warn(`${file.path}.${variant} is not smaller than the raw file`);
    }
    report.files.push({ path: file.path, bytes: body.length, br: file.br, verified: sha256 === file.sha256 });
  }

  const catalogBody = await read(join(dataDir, 'catalog.json'));
  if (!catalogBody) {
    error('catalog.json is missing');
  } else {
    /** @type {any} */
    let catalog;
    try {
      catalog = JSON.parse(catalogBody.toString('utf8'));
    } catch (cause) {
      error(`catalog.json is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    if (catalog) {
      const items = Array.isArray(catalog.items) ? catalog.items : [];
      if (items.length !== manifest.counts?.total) error(`counts.total ${manifest.counts?.total} != catalog items ${items.length}`);
      const ids = new Set();
      /** @type {Map<string, number>} */
      const categoryCounts = new Map();
      let previous = '';
      for (const item of items) {
        if (!item?.id) error('catalog item without id');
        else if (ids.has(item.id)) error(`duplicate id ${item.id}`);
        else ids.add(item.id);
        if (!item?.name) error(`item ${item?.id} has no name`);
        if (!item?.url || !/^https?:\/\//i.test(item.url)) error(`item ${item?.id} has no http url`);
        if (item?.kind !== 'skill' && item?.kind !== 'mcp') error(`item ${item?.id} has kind "${item?.kind}"`);
        if (item?.id && decodeId(encodeId(item.id)) !== item.id) error(`id ${item.id} does not round-trip through the item route`);
        if (!item?.category) warn(`item ${item?.id} has no category`);
        else if (!isCategoryId(item.category)) error(`item ${item.id} has unknown category "${item.category}"`);
        else categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1);
        const key = sortKey(item);
        if (previous && key < previous) warn(`catalog is not sorted at ${item?.id}`);
        previous = key;
      }
      const skills = items.filter((item) => item.kind === 'skill').length;
      const mcp = items.filter((item) => item.kind === 'mcp').length;
      if (skills !== manifest.counts?.skill) error(`counts.skill ${manifest.counts?.skill} != ${skills}`);
      if (mcp !== manifest.counts?.mcp) error(`counts.mcp ${manifest.counts?.mcp} != ${mcp}`);
      await verifyCategories(items.length, categoryCounts);
      const pendingWithoutSummary = items.filter((item) => item.kind === 'skill' && !item.summary).length;
      if (pendingWithoutSummary > 0) {
        warn(`${pendingWithoutSummary} skill(s) still wait for their page (detail pending) — run "npm run harvest" again`);
      }
      report.counts = { ...manifest.counts, items: items.length };
    }
  }
}

if (boolFlag(flags.json)) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
else {
  process.stdout.write(`snapshot ${report.snapshotId ?? '(none)'} in ${dataDir}\n`);
  if (report.counts) process.stdout.write(`items ${report.counts.total} (skill ${report.counts.skill}, mcp ${report.counts.mcp})\n`);
  for (const file of report.files) {
    process.stdout.write(`  ${file.verified ? 'ok  ' : 'BAD '} ${file.path} ${(file.bytes / 1024).toFixed(1)} KiB -> ${(file.br / 1024).toFixed(1)} KiB br\n`);
  }
  for (const warning of warnings.slice(0, 12)) process.stdout.write(`  warn ${warning}\n`);
  if (warnings.length > 12) process.stdout.write(`  warn ... and ${warnings.length - 12} more\n`);
  for (const failure of errors) process.stdout.write(`  FAIL ${failure}\n`);
  process.stdout.write(errors.length ? `${errors.length} error(s), ${warnings.length} warning(s)\n` : `ok, ${warnings.length} warning(s)\n`);
}

process.exit(errors.length ? 1 : 0);
