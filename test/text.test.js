import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  codeBlocks,
  commandsFrom,
  decodeEntities,
  githubRepoFromUrl,
  installCommandFrom,
  jsonLd,
  metaDescription,
  pageTitle,
  skillFileLinks,
  stripTags,
  summarize,
} from '../src/lib/text.js';
import { isSitemapIndex, parseLocs } from '../src/lib/sitemap.js';
import { decodeId, encodeId, fingerprint } from '../src/lib/ids.js';

test('decodeEntities handles named and numeric references', () => {
  assert.equal(decodeEntities('a &amp; b'), 'a & b');
  assert.equal(decodeEntities('Notion&#x27;s'), "Notion's");
  assert.equal(decodeEntities('&#8212;'), '\u2014');
  assert.equal(decodeEntities('&unknownent;'), '&unknownent;');
});

test('stripTags keeps block boundaries and decodes', () => {
  assert.equal(stripTags('<p>one</p><p>two</p>'), 'one two');
  assert.equal(stripTags('<script>var x = 1;</script><b>bold</b>'), 'bold');
});

test('summarize cuts on a sentence boundary when it can', () => {
  const long = `${'a'.repeat(180)}. ${'b'.repeat(200)}`;
  const summary = summarize(long, 200);
  assert.ok(summary.length <= 200);
  assert.ok(summary.endsWith('.'));
  assert.equal(summarize('short line'), 'short line');
});

test('codeBlocks strips a printed shell prompt so the command is runnable', () => {
  const html = '<pre><code><span class="opacity-50">$</span> npx skills add a/b</code\r\n        ></pre>';
  assert.deepEqual(codeBlocks(html), ['npx skills add a/b']);
});

test('codeBlocks keeps document order so a body note cannot shadow the page recipe', () => {
  // Real shape of skills.sh/marketing-skills/404-page-generator: the copy-button recipe is a
  // <code> near the top, and the rendered SKILL.md body (<pre>) says it moved to another repo.
  const recipe = 'npx skills add https://github.com/kostja94/marketing-skills --skill 404-page-generator';
  const bodyNote = 'npx skills add kostja94/pagina --skill page-builder';
  const html = `<button><code><span class="opacity-50">$</span> ${recipe}</code></button><article><pre>${bodyNote}</pre></article>`;
  assert.deepEqual(codeBlocks(html), [recipe, bodyNote]);
  assert.equal(installCommandFrom(codeBlocks(html)), recipe);
});

test('commandsFrom picks runnable lines in page order', () => {
  const blocks = ['/plugin marketplace add dotnet/skills\n/plugin install dotnet-ai@dotnet-agent-skills', '# a comment', 'open https://example.test'];
  assert.deepEqual(commandsFrom(blocks), [
    '/plugin marketplace add dotnet/skills',
    '/plugin install dotnet-ai@dotnet-agent-skills',
    'open https://example.test',
  ]);
  assert.equal(installCommandFrom(['npx skills add a/b@c']), 'npx skills add a/b@c');
});

test('metaDescription prefers the plain name over og', () => {
  const html = '<meta property="og:description" content="og text"><meta name="description" content="plain text">';
  assert.equal(metaDescription(html), 'plain text');
  assert.equal(metaDescription('<meta content="x" name="description">'), 'x');
});

test('pageTitle and jsonLd read head metadata', () => {
  assert.equal(pageTitle('<title>Thing — site</title>'), 'Thing \u2014 site');
  const nodes = jsonLd('<script type="application/ld+json">{"@type":"SoftwareApplication","name":"n"}</script>');
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].name, 'n');
  assert.deepEqual(jsonLd('<script type="application/ld+json">not json</script>'), []);
});

test('githubRepoFromUrl ignores paths and suffixes', () => {
  assert.equal(githubRepoFromUrl('https://github.com/owner/repo.git'), 'owner/repo');
  assert.equal(githubRepoFromUrl('https://github.com/owner/repo/tree/main/x'), 'owner/repo');
  assert.equal(githubRepoFromUrl('https://example.test/owner/repo'), undefined);
});

test('skillFileLinks keeps only links from the same repository', () => {
  const html = [
    '<a href="https://github.com/dotnet/skills/blob/main/plugins/a/skills/x/SKILL.md">x</a>',
    '<a href="https://github.com/other/repo/blob/main/somewhere/SKILL.md">elsewhere</a>',
  ].join('\n');
  assert.deepEqual(skillFileLinks(html, { repo: 'dotnet/skills' }), ['plugins/a/skills/x/SKILL.md']);
  assert.equal(skillFileLinks(html, { repo: 'dotnet/skills', max: 1 }).length, 1);
});

test('sitemap helpers read locs and detect an index', () => {
  const xml = '<urlset><url><loc>https://a.test/1</loc></url><url><loc>https://a.test/1</loc></url></urlset>';
  assert.deepEqual(parseLocs(xml), ['https://a.test/1']);
  assert.equal(isSitemapIndex('<sitemapindex><sitemap><loc>x</loc></sitemap></sitemapindex>'), true);
  assert.equal(isSitemapIndex(xml), false);
});

test('ids round-trip through the item route encoding', () => {
  for (const id of ['skill:generate-lut', 'skill:skills.sh/vercel-labs/skills/find-skills', 'mcp:notion']) {
    assert.equal(decodeId(encodeId(id)), id);
  }
  assert.equal(decodeId('not base64url!!'), undefined);
  assert.equal(decodeId('YWJj'), decodeId('YWJj'));
  assert.equal(fingerprint('x', 8).length, 8);
});
