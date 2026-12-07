/**
 * `npm run verify` is the last gate before publishing, so it is tested as a *command*, not as a set
 * of helpers: run the CLI the way an operator runs it.
 *
 * That is not a formality. The category checks once referenced a variable that only existed in
 * another branch of the function — every artifact on disk was perfect, every unit test passed, and
 * the gate itself was dead (it crashed before printing anything). Only an end-to-end run notices
 * that kind of bug.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildFixtureSnapshot, cleanup } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli/verify.js', import.meta.url));

/** @param {string} dataDir */
function runVerify(dataDir) {
  const result = spawnSync(process.execPath, [CLI, '--data', dataDir], { encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

test('verify passes on a freshly built snapshot', async () => {
  const { dataDir } = await buildFixtureSnapshot();
  try {
    const { status, output } = runVerify(dataDir);
    assert.equal(status, 0, output);
    assert.match(output, /items \d+ \(skill \d+, mcp \d+\)/);
    assert.match(output, /^ok, 0 warning\(s\)$/m);
  } finally {
    await cleanup(dataDir);
  }
});

test('verify fails when categories.json disagrees with the catalog', async () => {
  const { dataDir } = await buildFixtureSnapshot();
  try {
    const path = join(dataDir, 'categories.json');
    const index = JSON.parse(await readFile(path, 'utf8'));
    index.categories[0].items += 1;
    await writeFile(path, JSON.stringify(index));

    const { status, output } = runVerify(dataDir);
    assert.equal(status, 1, output);
    assert.match(output, /categories\.json claims \d+ items in "\w+", the catalog has \d+/);
  } finally {
    await cleanup(dataDir);
  }
});

test('verify fails when a category shard holds the wrong rows', async () => {
  const { dataDir } = await buildFixtureSnapshot();
  try {
    const path = join(dataDir, 'categories.json');
    const index = JSON.parse(await readFile(path, 'utf8'));
    const shardPath = join(dataDir, 'categories', `${index.categories[0].id}.json`);
    const shard = JSON.parse(await readFile(shardPath, 'utf8'));
    shard.items = shard.items.slice(1);
    await writeFile(shardPath, JSON.stringify(shard));

    const { status, output } = runVerify(dataDir);
    assert.equal(status, 1, output);
    assert.match(output, /categories\/\w+\.json holds \d+ rows, expected \d+/);
  } finally {
    await cleanup(dataDir);
  }
});
