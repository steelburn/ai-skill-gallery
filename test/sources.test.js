import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as ag from '../src/sources/agenticskills.js';
import * as sh from '../src/sources/skills-sh.js';

/** @param {string} name */
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

/** @param {string} slug @param {'skill' | 'mcp'} [kind] */
const item = (slug, kind = 'skill') => ({
  id: `${kind}:${slug}`,
  kind,
  slug,
  name: slug,
  source: /** @type {const} */ ('agenticskills'),
  url: `https://agenticskills.io/${kind === 'mcp' ? 'mcp' : 'skills'}/${slug}`,
});

test('agenticskills: the sitemap splits skills from MCP servers', () => {
  const items = ag.itemsFromSitemap(fixture('sitemap.xml'));
  assert.equal(items.length, 6);
  assert.deepEqual(
    items.map((entry) => `${entry.kind} ${entry.id}`),
    ['skill skill:generate-lut', 'skill skill:telegram-bot-ui', 'skill skill:ghostpaw-affinity', 'mcp mcp:notion', 'mcp mcp:linear', 'mcp mcp:hourtick'],
  );
  assert.equal(items[0].name, 'Generate Lut');
  assert.equal(items[0].url, 'https://agenticskills.io/skills/generate-lut');
  assert.equal(items[3].url, 'https://agenticskills.io/mcp/notion');
});

test('agenticskills: sitemap ignores landing pages and other hosts', () => {
  const xml = '<urlset><url><loc>https://agenticskills.io/skills</loc></url><url><loc>https://agenticskills.io/about</loc></url><url><loc>https://www.skills.sh/a/b/c</loc></url></urlset>';
  assert.deepEqual(ag.itemsFromSitemap(xml), []);
});

test('agenticskills: a skill page yields name, author, repo, install command and preview candidates', () => {
  const detail = ag.parseDetail(fixture('skill-page.html'), item('generate-lut'));
  assert.equal(detail.name, 'Generate LUT');
  assert.equal(detail.author, 'kaiyihe699-max');
  assert.match(String(detail.summary), /color-grading request/);
  assert.equal(detail.repo, 'kaiyihe699-max/codex-skills');
  assert.match(String(detail.installCommand), /^npx skills add /);
  assert.equal(detail.detailState, 'ready');
  assert.ok(Array.isArray(detail.skillMarkdownUrls));
  assert.ok(detail.skillMarkdownUrls.length > 0);
  assert.ok(detail.skillMarkdownUrls.every((url) => url.startsWith('https://raw.githubusercontent.com/kaiyihe699-max/codex-skills/')));
});

test('agenticskills: a nested playbook keeps the pinned skill path', () => {
  const detail = ag.parseDetail(fixture('skill-page-nested.html'), item('telegram-bot-ui'));
  assert.equal(detail.skillPath, 'skills/telegram-bot-ui');
  assert.ok(detail.skillMarkdownUrls.some((url) => url.includes('/skills/telegram-bot-ui/SKILL.md')));
});

test('agenticskills: a single-skill plugin keeps its member path', () => {
  const detail = ag.parseDetail(fixture('skill-page-plugin.html'), item('agent-skills'));
  assert.ok(detail.repo);
  assert.match(String(detail.skillPath), /plugins\/agent-skills\/skills\/code-reviewer/);
  assert.equal(detail.pack, undefined);
  assert.ok(detail.skillMarkdownUrls.some((url) => url.includes('/plugins/agent-skills/skills/code-reviewer/SKILL.md')));
});

test('agenticskills: a collection is a pack, with member files and no preview guess', () => {
  const detail = ag.parseDetail(fixture('skill-page-collection.html'), item('dotnet-agent-skills'));
  assert.equal(detail.pack, true);
  assert.deepEqual(detail.skillFiles, ['plugins/dotnet-ai/skills/build-dotnet-app/SKILL.md', 'plugins/dotnet-ai/skills/test-dotnet-app/SKILL.md']);
  assert.deepEqual(detail.skillMarkdownUrls, []);
  assert.equal(detail.author, 'dotnet');
  assert.deepEqual(detail.commands, [
    '/plugin marketplace add dotnet/skills',
    '/plugin install dotnet-ai@dotnet-agent-skills',
    'open https://github.com/dotnet/skills/tree/main/plugins/dotnet-ai',
  ]);
});

test('agenticskills: an MCP page yields a runnable server config', () => {
  const detail = ag.parseDetail(fixture('mcp-page.html'), item('monday', 'mcp'));
  assert.equal(detail.mcp?.name, 'monday-mcp');
  assert.equal(detail.mcp?.url, 'https://mcp.monday.com/mcp');
  assert.equal(detail.mcp?.transport, 'http');
  assert.equal(detail.summary, 'AI agents interact with monday.com boards, items, and workflows.');
});

test('agenticskills: an npx-style MCP page yields command and args', () => {
  const detail = ag.parseDetail(fixture('mcp-page-npx.html'), item('taskmaster', 'mcp'));
  assert.deepEqual(detail.mcp, { name: 'taskmaster-ai', transport: 'stdio', command: 'npx', args: ['-y', 'task-master-ai'] });
});

test('agenticskills: a page with no parseable config stays empty instead of inventing one', () => {
  const detail = ag.parseDetail(fixture('mcp-page-manual.html'), item('notion', 'mcp'));
  assert.equal(detail.mcp, undefined);
  assert.equal(detail.summary, "Pages, databases, search, and comments via Notion's hosted MCP.");
});

test('agenticskills: command helpers normalise the three recipe styles', () => {
  assert.equal(ag.repoFromInstallCommand('npx skills add owner/repo@skill'), 'owner/repo');
  assert.equal(ag.repoFromInstallCommand('npx skills add https://github.com/owner/repo --skill name'), 'owner/repo');
  assert.equal(ag.skillFromInstallCommand('npx skills add owner/repo@skill'), 'skill');
  assert.equal(ag.repoFromCommands(['/plugin marketplace add dotnet/skills']), 'dotnet/skills');
  assert.equal(ag.primaryCommand(['/plugin install a@b', 'npx skills add x/y@z']), 'npx skills add x/y@z');
  assert.deepEqual(ag.titleParts('Notion MCP Server — Notion | AgenticSkills'), { name: 'Notion MCP Server', author: 'Notion' });
});

test('skills.sh: only three-segment skill pages become items', () => {
  assert.equal(sh.itemFromLoc('https://www.skills.sh/vercel-labs/agent-skills'), undefined);
  assert.equal(sh.itemFromLoc('https://www.skills.sh/owner/repo/skill')?.id, 'skill:skills.sh/owner/repo/skill');
  assert.equal(sh.itemFromLoc('https://example.test/owner/repo/skill'), undefined);
  const items = sh.itemsFromSitemap(fixture('sitemap-skills-sh.xml'));
  assert.deepEqual(
    items.map((entry) => entry.slug),
    ['vercel-labs/skills/find-skills', 'heygen-com/hyperframes/hyperframes-cli'],
  );
});

test('skills.sh: the recipe naming this skill beats a whole-repo or body-note recipe', () => {
  const entry = sh.itemFromLoc('https://www.skills.sh/acme/skills/pdf-tools');
  assert.ok(entry);
  const html = [
    '<meta name="description" content="PDF helpers.">',
    '<button><code>npx skills add https://github.com/acme/skills</code></button>',
    '<article><pre>npx skills add acme/old --skill legacy-pdf</pre></article>',
    '<button><code>npx skills add https://github.com/acme/skills --skill pdf-tools</code></button>',
  ].join('');
  const detail = sh.parseDetail(html, entry);
  assert.equal(detail.installCommand, 'npx skills add https://github.com/acme/skills --skill pdf-tools');
  assert.equal(detail.skillName, 'pdf-tools');
});

test('skills.sh: a skill page yields its JSON-LD text and install command', () => {
  const entry = sh.itemFromLoc('https://www.skills.sh/vercel-labs/skills/find-skills');
  assert.ok(entry);
  const detail = sh.parseDetail(fixture('skill-page-skills-sh.html'), entry);
  assert.equal(detail.name, 'find-skills');
  assert.equal(detail.author, 'vercel-labs');
  assert.equal(detail.repo, 'vercel-labs/skills');
  assert.equal(detail.installCommand, 'npx skills add https://github.com/vercel-labs/skills --skill find-skills');
  assert.equal(detail.skillName, 'find-skills');
  assert.match(String(detail.summary), /discovers? and installs? agent skills|discover and install agent skills/i);
});
