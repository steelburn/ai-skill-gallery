/**
 * agenticskills.io adapter — the origin of the gallery. One flat `sitemap.xml` lists both halves:
 * `/skills/<slug>` for playbooks and `/mcp/<slug>` for MCP servers.
 *
 * List side is free (one request). Detail side is one page per entry and is what made the old
 * in-app gallery slow, so the harvest materialises it once, offline.
 */

import {
  codeBlocks,
  commandsFrom,
  githubRepoFromUrl,
  installCommandFrom,
  isRecord,
  jsonLd,
  metaDescription,
  pageTitle,
  skillFileLinks,
  stripTags,
  summarize,
} from '../lib/text.js';

/** @typedef {import('../lib/categorize.js').CategoryId} CategoryId */

export const sourceId = 'agenticskills';
export const origin = 'https://agenticskills.io';
export const sitemaps = [`${origin}/sitemap.xml`];

/** @typedef {import('../types.js').CatalogItem} CatalogItem */
/** @typedef {import('../types.js').McpConfig} McpConfig */

/**
 * `generate-lut` -> `Generate Lut`. The site does not put display names in the sitemap.
 *
 * @param {string} slug
 * @returns {string}
 */
export function deriveName(slug) {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => (/^[a-z]{1,3}$/i.test(word) && word === word.toLowerCase() && word.length <= 2 ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

/**
 * @param {'skill' | 'mcp'} kind
 * @param {string} slug
 */
export function pageUrl(kind, slug) {
  return `${origin}/${kind === 'mcp' ? 'mcp' : 'skills'}/${slug}`;
}

/**
 * Every skill and MCP page in the sitemap.
 *
 * @param {string} xml
 * @returns {CatalogItem[]}
 */
export function itemsFromSitemap(xml) {
  /** @type {CatalogItem[]} */
  const items = [];
  const seen = new Set();
  for (const match of String(xml ?? '').matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const parsed = /^https?:\/\/agenticskills\.io\/(skills|mcp)\/([^/?#]+)\/?$/i.exec(match[1].trim());
    if (!parsed) continue;
    const kind = /** @type {'skill' | 'mcp'} */ (parsed[1].toLowerCase() === 'mcp' ? 'mcp' : 'skill');
    const slug = decodeURIComponent(parsed[2]);
    const id = `${kind}:${slug}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, kind, slug, name: deriveName(slug), source: sourceId, url: pageUrl(kind, slug) });
  }
  return items;
}

/**
 * `<Name> — AI Agent Skill by <author> | AgenticSkills`
 * `<Name> — AI Agent Skill collection by <author> | AgenticSkills`
 * `<Name> — <author> | AgenticSkills`
 *
 * @param {string} title
 * @returns {{ name?: string, author?: string }}
 */
export function titleParts(title) {
  const cleaned = stripTags(title).replace(/\s*\|\s*AgenticSkills\s*$/i, '').trim();
  const [left, right] = cleaned.split(/\s+[\u2014\u2013-]\s+/, 2);
  const author = right
    ?.replace(/^(?:AI Agent Skills?|Agent Skills?)(?:\s+collections?)?\s+by\s+/i, '')
    .replace(/^by\s+/i, '')
    .trim();
  return {
    name: left?.trim() || undefined,
    author: author || undefined,
  };
}

/**
 * `npx skills add owner/repo@skill` (or a plain `owner/repo`) -> `owner/repo`.
 *
 * @param {string | undefined} command
 * @returns {string | undefined}
 */
export function repoFromInstallCommand(command) {
  if (!command) return undefined;
  const match =
    /npx\s+skills\s+add\s+(?:https?:\/\/(?:www\.)?github\.com\/)?([^\s@/]+\/[^\s@/]+)(?:@([^\s]+))?/i.exec(command);
  if (!match) return undefined;
  return match[1].replace(/\.git$/i, '');
}

/**
 * `npx skills add owner/repo@skill` -> `skill`.
 *
 * @param {string | undefined} command
 * @returns {string | undefined}
 */
export function skillFromInstallCommand(command) {
  if (!command) return undefined;
  const match = /npx\s+skills\s+add\s+\S+@([^\s]+)/i.exec(command);
  return match ? match[1].trim() : undefined;
}

/**
 * The repository a page points at, whichever command style it uses: `npx skills add owner/repo`,
 * `/plugin marketplace add owner/repo`, or a plain GitHub link.
 *
 * @param {string[]} commands
 * @returns {string | undefined}
 */
export function repoFromCommands(commands) {
  for (const command of commands) {
    const fromInstall = repoFromInstallCommand(command);
    if (fromInstall) return fromInstall;
    const plugin = /\/plugin\s+marketplace\s+add\s+(\S+)/i.exec(command);
    if (plugin) return plugin[1].replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/\.git$/i, '');
    const github = githubRepoFromUrl(command);
    if (github) return github;
  }
  return undefined;
}

/**
 * The command a user actually runs to add this entry: an `npx skills add` recipe wins, then a
 * plugin pack install, then any other recognised command.
 *
 * @param {string[]} commands
 * @returns {string | undefined}
 */
export function primaryCommand(commands) {
  return (
    commands.find((command) => /^npx\s+skills\s+add\b/i.test(command)) ??
    commands.find((command) => /^\/plugin\s+/i.test(command)) ??
    commands[0]
  );
}

/**
 * The manual recipe pins the folder the playbook lives in:
 * `sparse-checkout set <path>` then `cp -R /tmp/agenticskills-<slug>/<path>/. <dest>`.
 *
 * @param {string[]} blocks
 * @param {string} slug
 * @returns {string | undefined}
 */
export function skillPathFromRecipe(blocks, slug) {
  for (const block of blocks) {
    const sparse = /sparse-checkout\s+set\s+(\S+)/i.exec(block);
    if (sparse) return sparse[1].replace(/\/+$/, '');
    const copy = new RegExp(`agenticskills-${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^\\s]+?)/?\\.`, 'i').exec(block);
    if (copy) return copy[1].replace(/\/+$/, '');
  }
  return undefined;
}

/**
 * The first `{"mcpServers": {...}}` block on a page, normalised to one server entry.
 *
 * @param {string[]} blocks
 * @returns {McpConfig | undefined}
 */
export function mcpConfigFromBlocks(blocks) {
  for (const block of blocks) {
    const start = block.indexOf('"mcpServers"');
    if (start < 0) continue;
    const open = block.lastIndexOf('{', start);
    if (open < 0) continue;
    const json = block.slice(open);
    /** @type {any} */
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch {
      // The block may carry trailing prose; retry with the last balanced brace.
      const end = json.lastIndexOf('}');
      if (end < 0) continue;
      try {
        parsed = JSON.parse(json.slice(0, end + 1));
      } catch {
        continue;
      }
    }
    const servers = isRecord(parsed?.mcpServers) ? parsed.mcpServers : undefined;
    if (!servers) continue;
    const [name, config] = Object.entries(servers)[0] ?? [];
    if (!name || !isRecord(config)) continue;
    const command = typeof config.command === 'string' ? config.command : undefined;
    const args = Array.isArray(config.args) ? config.args.filter((arg) => typeof arg === 'string') : [];
    const url = typeof config.url === 'string' ? config.url : undefined;
    const env = isRecord(config.env)
      ? Object.fromEntries(Object.entries(config.env).filter(([, value]) => typeof value === 'string'))
      : undefined;
    if (!command && !url) continue;
    return {
      name,
      transport: /** @type {const} */ (url && !command ? 'http' : 'stdio'),
      ...(command ? { command } : {}),
      ...(args.length ? { args } : {}),
      ...(url ? { url } : {}),
      ...(env && Object.keys(env).length ? { env } : {}),
    };
  }
  return undefined;
}

/**
 * `claude mcp add <name> -- <command> <args...>`
 *
 * @param {string[]} blocks
 * @returns {McpConfig | undefined}
 */
export function mcpConfigFromCli(blocks) {
  for (const block of blocks) {
    const match = /claude\s+mcp\s+add\s+(?:--scope\s+\S+\s+)?([^\s]+)\s+--\s+([\s\S]+)/i.exec(block);
    if (!match) continue;
    const argv = match[2]
      .split(/\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    const [command, ...args] = argv;
    if (!command) continue;
    return { name: match[1], transport: 'stdio', command, ...(args.length ? { args } : {}) };
  }
  return undefined;
}

/**
 * Skill-manifest candidates, most specific first. The harvest tries them in order and keeps the
 * first one that answers, so an install later needs no GitHub lookup of its own.
 *
 * @param {string | undefined} repo
 * @param {string} slug
 * @param {{ path?: string, name?: string }} [options]
 * @returns {string[]}
 */
export function skillMarkdownUrls(repo, slug, options = {}) {
  if (!repo) return [];
  const paths = [
    options.path ? `${options.path}/SKILL.md` : undefined,
    options.name ? `${options.name}/SKILL.md` : undefined,
    `${slug}/SKILL.md`,
    `skills/${slug}/SKILL.md`,
    '.claude/skills/SKILL.md'.replace('/SKILL.md', `/${slug}/SKILL.md`),
    'SKILL.md',
  ].filter(/** @returns {value is string} */ (value) => Boolean(value));
  return [...new Set(paths)].map((path) => `https://raw.githubusercontent.com/${repo}/HEAD/${path}`);
}

/**
 * Read the page's own taxonomy.
 *
 * Every detail page prints a `BreadcrumbList` — `Home > Design & UI/UX > Stitch Skills` — where the
 * middle entry links to `/category/<slug>`. That is the source's editorial category, and the only
 * place a real (non-derived) category exists in the whole gallery. `keywords` / `featureList` in
 * the page's `SoftwareApplication` node carry the tag list.
 *
 * @param {string} html
 * @returns {{ category?: string, tags?: string[] }}
 */
export function taxonomyFrom(html) {
  /** @type {string | undefined} */
  let category;
  /** @type {string[]} */
  const tags = [];

  for (const node of jsonLd(html)) {
    const rawType = node['@type'];
    const types = Array.isArray(rawType) ? rawType : [rawType];
    if (types.includes('BreadcrumbList') && Array.isArray(node.itemListElement)) {
      for (const entry of node.itemListElement) {
        if (!isRecord(entry)) continue;
        const link = isRecord(entry.item) ? entry.item['@id'] ?? entry.item.url : entry.item;
        const slug = /\/category\/([a-z0-9-]+)/i.exec(typeof link === 'string' ? link : '')?.[1];
        if (slug) category = slug.toLowerCase();
      }
    }
    for (const field of ['keywords', 'featureList']) {
      const value = node[field];
      if (typeof value === 'string') tags.push(...value.split(','));
      else if (Array.isArray(value)) tags.push(...value.filter((entry) => typeof entry === 'string'));
    }
  }

  const unique = [...new Set(tags.map((tag) => stripTags(tag).replace(/\s+/g, ' ').trim()).filter(Boolean))]
    .filter((tag) => tag.length <= 32)
    .slice(0, 8);

  return { ...(category ? { category } : {}), ...(unique.length ? { tags: unique } : {}) };
}

/**
 * Read a skill or MCP page into the extra fields the gallery needs.
 *
 * @param {string} html
 * @param {CatalogItem} item
 * @returns {Partial<CatalogItem>}
 */
export function parseDetail(html, item) {
  const title = titleParts(pageTitle(html));
  const description = metaDescription(html);
  const blocks = codeBlocks(html);
  const commands = commandsFrom(blocks);
  const installCommand = primaryCommand(commands);
  const repo = repoFromCommands(commands) ?? blocks.map(githubRepoFromUrl).find(Boolean);
  const summary = description ? summarize(description) : undefined;
  const taxonomy = taxonomyFrom(html);

  /** @type {Partial<CatalogItem>} */
  const detail = {
    ...(title.name ? { name: title.name } : {}),
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    ...(title.author ? { author: title.author } : {}),
    ...(repo ? { repo } : {}),
    ...(commands.length ? { commands } : {}),
    ...(taxonomy.category ? { category: taxonomy.category } : {}),
    ...(taxonomy.tags ? { tags: taxonomy.tags } : {}),
  };

  if (item.kind === 'mcp') {
    const mcp = mcpConfigFromBlocks(blocks) ?? mcpConfigFromCli(blocks);
    return { ...detail, ...(mcp ? { mcp } : {}), detailState: /** @type {const} */ ('ready') };
  }

  const name = skillFromInstallCommand(installCommand) ?? title.name ?? item.slug;
  const skillPath = skillPathFromRecipe(blocks, item.slug);
  const skillFiles = skillFileLinks(html, { repo });
  // A page that lists several SKILL.md files is a plugin pack, not one playbook: publishing a
  // preview of its first member would misrepresent the entry.
  const isPack = skillFiles.length > 1;
  // Real links from the page beat guesses: a plugin pack lives somewhere a slug search never finds.
  const fromLinks = repo && !isPack && skillFiles.length ? skillFiles.map((path) => `https://raw.githubusercontent.com/${repo}/HEAD/${path}`) : [];
  const candidates = isPack
    ? []
    : [...new Set([...fromLinks, ...skillMarkdownUrls(repo, item.slug, { path: skillPath, name: item.slug })])].slice(0, 6);
  return {
    ...detail,
    ...(installCommand ? { installCommand } : {}),
    ...(skillPath ? { skillPath } : {}),
    ...(skillFiles.length ? { skillFiles } : {}),
    ...(isPack ? { pack: true } : {}),
    skillName: name,
    skillMarkdownUrls: candidates,
    detailState: /** @type {const} */ ('ready'),
  };
}
