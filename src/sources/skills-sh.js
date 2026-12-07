/**
 * skills.sh adapter — a second, much larger skill registry (20k pages across two numbered
 * sitemaps). Entries are `/<owner>/<repo>/<skill>`; `/<owner>/<repo>` is a repository landing
 * page and is skipped, it is not installable on its own.
 */

import {
  codeBlocks,
  commandsFrom,
  githubRepoFromUrl,
  isRecord,
  jsonLd,
  metaDescription,
  pageTitle,
  skillFileLinks,
  stripTags,
  summarize,
} from '../lib/text.js';
import { parseLocs } from '../lib/sitemap.js';
import { repoFromCommands } from './agenticskills.js';

export const sourceId = 'skills.sh';
export const origin = 'https://www.skills.sh';
export const sitemapIndex = `${origin}/sitemap.xml`;

/** Ids from this source carry the site prefix so both catalogs share one id space. */
export const ID_PREFIX = 'skills.sh/';

/** @typedef {import('../types.js').CatalogItem} CatalogItem */

/**
 * @param {string} slug
 * @returns {string}
 */
export function deriveName(slug) {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * `https://www.skills.sh/owner/repo/skill` -> item. Repository landing pages return undefined.
 *
 * @param {string} loc
 * @returns {CatalogItem | undefined}
 */
export function itemFromLoc(loc) {
  const url = new URL(loc);
  if (!/(^|\.)skills\.sh$/i.test(url.hostname)) return undefined;
  const segments = url.pathname.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment));
  if (segments.length < 3) return undefined;
  const slug = segments.join('/');
  return {
    id: `skill:${ID_PREFIX}${slug}`,
    kind: 'skill',
    slug,
    name: deriveName(segments[segments.length - 1]),
    source: sourceId,
    url: `${origin}/${slug}`,
  };
}

/**
 * @param {string} xml
 * @returns {CatalogItem[]}
 */
export function itemsFromSitemap(xml) {
  /** @type {CatalogItem[]} */
  const items = [];
  for (const loc of parseLocs(xml)) {
    const item = itemFromLoc(loc);
    if (item) items.push(item);
  }
  return items;
}

/**
 * The `SoftwareApplication` JSON-LD block skills.sh embeds for crawlers.
 *
 * @param {string} html
 * @returns {{ name?: string, description?: string, publisher?: string }}
 */
export function applicationJsonLd(html) {
  for (const node of jsonLd(html)) {
    const type = node['@type'];
    const isApp = type === 'SoftwareApplication' || (Array.isArray(type) && type.includes('SoftwareApplication'));
    if (!isApp) continue;
    const publisher = isRecord(node.publisher) ? node.publisher.name : node.publisher;
    return {
      name: typeof node.name === 'string' ? node.name : undefined,
      description: typeof node.description === 'string' ? node.description : undefined,
      publisher: typeof publisher === 'string' ? publisher : undefined,
    };
  }
  return {};
}

/**
 * `npx skills add https://github.com/<owner>/<repo> --skill <name>`
 *
 * @param {string | undefined} command
 * @returns {string | undefined}
 */
export function skillFromInstallCommand(command) {
  if (!command) return undefined;
  const flagged = /--skill\s+([^\s]+)/i.exec(command);
  if (flagged) return flagged[1];
  const at = /npx\s+skills\s+add\s+\S+@([^\s]+)/i.exec(command);
  return at ? at[1] : undefined;
}

/**
 * @param {string} html
 * @param {CatalogItem} item
 * @returns {Partial<CatalogItem>}
 */
export function parseDetail(html, item) {
  const ld = applicationJsonLd(html);
  const description = ld.description ?? metaDescription(html);
  const blocks = codeBlocks(html);
  const commands = commandsFrom(blocks);
  const segments = item.slug.split('/');
  const skill = segments[segments.length - 1];
  // A page can print several `npx skills add` recipes: a whole-repo one and the per-skill one.
  // Prefer the recipe that names THIS page's skill, whatever its ordering, and fall back to the
  // first one only when none matches.
  const key = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const installCandidates = commands.filter((command) => /^npx\s+skills\s+add\b/i.test(command));
  const installCommand =
    installCandidates.find((command) => key(skillFromInstallCommand(command)) === key(skill)) ?? installCandidates[0];
  const repo = repoFromCommands(commands) ?? blocks.map(githubRepoFromUrl).find(Boolean);
  const repoFromSlug = segments.length >= 2 ? `${segments[0]}/${segments[1]}` : undefined;
  const title = stripTags(pageTitle(html)).split(/\s+[\u2014\u2013-]\s+/, 1)[0]?.trim();
  const name = ld.name ?? skillFromInstallCommand(installCommand) ?? item.name ?? title;
  const summary = description ? summarize(description) : undefined;
  const resolvedRepo = repo ?? repoFromSlug;
  const skillFiles = skillFileLinks(html, { repo: resolvedRepo });

  return {
    ...(name ? { name } : {}),
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    ...(ld.publisher ? { author: ld.publisher } : {}),
    ...(resolvedRepo ? { repo: resolvedRepo } : {}),
    ...(installCommand ? { installCommand } : {}),
    ...(commands.length ? { commands } : {}),
    ...(skillFiles.length > 1 ? { skillFiles, pack: true } : skillFiles.length ? { skillFiles } : {}),
    skillName: skillFromInstallCommand(installCommand) ?? skill,
    skillMarkdownUrls: resolvedRepo
      ? [
          `https://raw.githubusercontent.com/${resolvedRepo}/HEAD/${skill}/SKILL.md`,
          `https://raw.githubusercontent.com/${resolvedRepo}/HEAD/skills/${skill}/SKILL.md`,
          `https://raw.githubusercontent.com/${resolvedRepo}/HEAD/SKILL.md`,
        ]
      : [],
    detailState: /** @type {const} */ ('ready'),
  };
}
