#!/usr/bin/env node
/**
 * `npm run check` — the gate. Syntax-checks every source file, then runs the test suite.
 *
 * Kept dependency-free on purpose: `node --check` catches the parse errors that would break a
 * harvest at 03:00, and the tests cover the parsers against captured pages.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {string} dir
 * @param {string[]} [found]
 * @returns {string[]}
 */
function walk(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, found);
    else if (entry.name.endsWith('.js')) found.push(path);
  }
  return found;
}

const files = [...walk('src'), ...walk('test'), ...walk('scripts')];
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    process.stdout.write(`syntax FAIL ${file}\n${result.stderr}`);
  }
}
process.stdout.write(`syntax ok on ${files.length - failed}/${files.length} file(s)\n`);
if (failed) process.exit(1);

const tests = spawnSync(process.execPath, ['--test', 'test/*.test.js'], { stdio: 'inherit' });
process.exit(tests.status ?? 1);
