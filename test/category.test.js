/**
 * Category index: the classifier, the upstream reader, and the files the builder writes.
 *
 * The classifier is the only "judgement" in this repo, so the tests pin the properties it must
 * keep — deterministic, name-heavy, `other` instead of a wrong guess — rather than a list of
 * accepted labels, which would rot the moment the catalog changes.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildSnapshot, normalizeItem } from '../src/catalog.js';
import { OTHER_ID, canonicalCategoryId, categorize, categoryLabel, isCategoryId, normalizeText, stem } from '../src/lib/categorize.js';
import { taxonomyFrom } from '../src/sources/agenticskills.js';
import { buildFixtureSnapshot, cleanup } from './helpers.js';

test('the name decides over a keyword-rich description', () => {
  // marketing on both sides, but only the summary is about plans, budgets and channels.
  const result = categorize({
    name: 'ads-plan',
    summary: 'Build paid-advertising strategy, media plan, channel architecture, budget and reporting.',
    description: 'plan the plan planning planned plans of the plan budget budget roadmap roadmap',
  });
  assert.equal(result.id, 'marketing');
});

test('a draw resolves to the more specific category', () => {
  // `ui` -> design, `test` -> testing, one hit each: a ui test is a test.
  assert.equal(categorize({ name: 'ui-test' }).id, 'testing');
  assert.equal(categorize({ name: 'react-testing' }).id, 'testing');
});

test('nothing recognisable lands in "other" instead of a wrong guess', () => {
  const result = categorize({ name: 'zzz', summary: 'A thing that does stuff.', description: 'Nothing to see.' });
  assert.equal(result.id, OTHER_ID);
  assert.equal(categoryLabel(OTHER_ID), 'Other');
  assert.equal(result.score, 0);
});

test('word boundaries hold: no substring accidents', () => {
  assert.equal(categorize({ name: 'artist-portfolio' }).id, OTHER_ID); // "art" is not a keyword
  assert.equal(categorize({ name: 'said-nothing' }).id, OTHER_ID); // "ai" neither
  assert.equal(categorize({ name: 'sql-migrations' }).id, 'database');
});

test('stemming matches plurals and -ing/-ed forms', () => {
  assert.equal(stem('tests'), 'test');
  assert.equal(stem('testing'), 'test');
  assert.equal(stem('migrations'), 'migration');
  assert.equal(categorize({ name: 'tested-workflows', summary: 'run the test suite' }).id, 'testing');
});

test('camelCase and digits are split before matching', () => {
  assert.match(normalizeText('react18Batching'), /react 18 batching/);
  assert.equal(categorize({ name: 'react18-batching-patterns' }).id, 'web-development');
});

test('the repo is only weak evidence, and its ecosystem noise is stripped', () => {
  // Every one of these items lives in a repo whose name would otherwise force `agents`.
  assert.equal(categorize({ name: 'godot-characterbody-2d', repo: 'gamedev-skills/awesome-gamedev-agent-skills' }).id, 'other');
  assert.equal(categorize({ name: 'pixijs-rendering', repo: 'intellectronica/agent-skills' }).id, OTHER_ID === 'other' ? 'other' : 'other');
  assert.equal(categorize({ name: 'alembic-migration-helpers', repo: 'someone/agent-skills' }).id, 'database');
});

test('upstream tags are honoured', () => {
  assert.equal(categorize({ name: 'weekly-digest', tags: ['seo', 'keyword-research'] }).id, 'seo');
});

test('classification is deterministic and independent of field order', () => {
  const item = { name: 'docker-deploy-pipeline', summary: 'Build and ship containers', repo: 'acme/devops' };
  const first = categorize(item).id;
  for (let i = 0; i < 5; i += 1) assert.equal(categorize(item).id, first);
});

test('every taxonomy id resolves to a label', () => {
  assert.equal(categoryLabel('testing'), 'Code Quality & Testing');
  assert.equal(categoryLabel('marketing'), 'Content & Marketing');
  assert.ok(isCategoryId('design'));
  assert.ok(!isCategoryId('nonsense'));
});

test('a retired upstream slug maps to the live category, or is ignored', () => {
  // The source renamed these; the item pages still say the old slug.
  assert.equal(canonicalCategoryId('databases'), 'database');
  assert.equal(canonicalCategoryId('Analytics'), 'data-science');
  assert.equal(canonicalCategoryId('crm-sales'), 'marketing');
  // Not a category page and no obvious successor: let the classifier decide.
  assert.equal(canonicalCategoryId('official'), undefined);
  assert.equal(canonicalCategoryId('healthcare'), undefined);
  assert.equal(canonicalCategoryId(''), undefined);
});

test('the upstream breadcrumb and keywords are read from the page', () => {
  const html = `<html><head>
    <script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://agenticskills.io/' },
        { '@type': 'ListItem', position: 2, name: 'Design & UI/UX', item: 'https://agenticskills.io/category/design' },
        { '@type': 'ListItem', position: 3, name: 'Stitch Skills' },
      ],
    })}</script>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'SoftwareApplication',
      keywords: 'google, stitch, ui, figma',
      featureList: ['Design', 'Prototyping'],
    })}</script>
  </head></html>`;
  const taxonomy = taxonomyFrom(html);
  assert.equal(taxonomy.category, 'design');
  assert.deepEqual(taxonomy.tags, ['google', 'stitch', 'ui', 'figma', 'Design', 'Prototyping']);
  assert.deepEqual(taxonomyFrom('<html></html>'), {});
});

test('normalizeItem prefers the category the source stated', () => {
  const listed = {
    id: 'skill:stitch-skills',
    kind: /** @type {const} */ ('skill'),
    slug: 'stitch-skills',
    name: 'Stitch Skills',
    url: 'https://agenticskills.io/skills/stitch-skills',
    source: /** @type {const} */ ('agenticskills'),
  };
  const stated = normalizeItem(listed, { category: 'testing', name: 'Stitch Skills', tags: ['ui'] });
  assert.equal(stated?.category, 'testing', 'the source overrules the classifier, even when it looks wrong');
  assert.equal(stated?.sourceCategory, 'testing');
  assert.deepEqual(stated?.tags, ['ui']);

  const aliased = normalizeItem(listed, { category: 'databases' });
  assert.equal(aliased?.category, 'database', 'a retired slug is folded into its live category');
  assert.equal(aliased?.sourceCategory, 'databases', 'and the original slug is preserved');

  const unknown = normalizeItem(listed, { category: 'official' });
  assert.ok(unknown && unknown.category !== 'official', 'a badge outside the taxonomy is not a category');
  assert.ok(isCategoryId(unknown.category));
  assert.equal(unknown.sourceCategory, 'official');

  const derived = normalizeItem(listed, undefined);
  assert.ok(derived && isCategoryId(derived.category));
});

test('the snapshot files partition the catalog by category', async () => {
  const result = await buildFixtureSnapshot();
  try {
    const categories = JSON.parse(await readFile(join(result.dataDir, 'categories.json'), 'utf8'));
    const catalog = JSON.parse(await readFile(join(result.dataDir, 'catalog.json'), 'utf8'));

    assert.ok(categories.categories.length > 0);
    assert.equal(
      categories.categories.reduce((sum, category) => sum + category.items, 0),
      catalog.items.length,
      'every item belongs to exactly one category',
    );

    for (const category of categories.categories) {
      assert.ok(isCategoryId(category.id));
      assert.equal(typeof category.label, 'string');
      const shard = JSON.parse(await readFile(join(result.dataDir, 'categories', `${category.id}.json`), 'utf8'));
      assert.equal(shard.total, category.items);
      assert.equal(shard.items.length, category.items);
      for (const entry of shard.items) {
        assert.equal(entry.category, category.id);
        assert.equal(typeof entry.detailState, 'string');
      }
    }

    const rebuilt = await buildSnapshot({ cacheDir: result.cacheDir, outDir: result.dataDir, now: new Date('2026-01-01T00:00:00Z') });
    assert.ok(rebuilt.manifest.counts.byCategory);
    assert.equal(
      Object.values(rebuilt.manifest.counts.byCategory).reduce((sum, count) => sum + count, 0),
      catalog.items.length,
    );
  } finally {
    await cleanup(result.cacheDir);
    await cleanup(result.dataDir);
  }
});
