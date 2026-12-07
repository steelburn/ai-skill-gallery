/**
 * Text helpers for reading catalog pages without an HTML parser dependency.
 *
 * The pages we read are React/Next.js output with server-rendered content, so the rules are
 * deliberately simple: strip script/style, strip tags, decode entities, collapse whitespace.
 * Anything that needs more structure is read from the embedded JSON-LD block instead.
 */

const NAMED_ENTITIES = /** @type {Record<string, string>} */ ({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  rsquo: '\u2019',
  lsquo: '\u2018',
  ldquo: '\u201c',
  rdquo: '\u201d',
});

/**
 * @param {string} value
 * @returns {string}
 */
export function decodeEntities(value) {
  return String(value ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/** @param {string} value */
export function collapse(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Inline tags leave no space behind, block tags do — otherwise `<p>one</p><p>two</p>` collapses
 * into `onetwo`.
 *
 * @param {string} html
 * @returns {string}
 */
export function stripTags(html) {
  return collapse(
    decodeEntities(
      String(html ?? '')
        .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer)>/gi, ' ')
        .replace(/<[^>]+>/g, ''),
    ),
  );
}

/**
 * Trim a description to one readable line.
 *
 * @param {string} value
 * @param {number} [max]
 * @returns {string}
 */
export function summarize(value, max = 200) {
  const text = collapse(value);
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (stop > max * 0.5) return cut.slice(0, stop + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
}

/**
 * Every `<pre>`/`<code>` block on a page, as cleaned text lines. Copy-paste recipes and MCP
 * definitions both live in these.
 *
 * @param {string} html
 * @returns {string[]}
 */
export function codeBlocks(html) {
  const source = String(html ?? '');
  /** @type {string[]} */
  const blocks = [];
  const seen = new Set();
  const push = (raw) => {
    const text = decodeEntities(String(raw ?? '').replace(/<[^>]+>/g, ''))
      .split(/\r?\n/)
      // A printed shell prompt is not part of the command the user will run.
      .map((line) => line.replace(/^\$\s+/, '').replace(/\s+$/, ''))
      .join('\n')
      .trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    blocks.push(text);
  };
  // One pass in document order. Collecting all <pre> before all <code> reorders the page: skills.sh
  // prints the canonical recipe in a copy-button <code> near the top, while the rendered SKILL.md
  // body (in <pre>) can contain a note such as "this skill moved to <other repo> --skill <other>".
  // Two passes let that body note win, and the catalog advertised the wrong install command.
  for (const match of source.matchAll(/<(pre|code)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) push(match[2]);
  return blocks;
}

/**
 * Content of the first `<title>`.
 *
 * @param {string} html
 * @returns {string}
 */
export function pageTitle(html) {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html ?? ''));
  return match ? stripTags(match[1]) : '';
}

/**
 * The first block that carries an `npx skills add` recipe.
 *
 * @param {string[]} blocks
 * @returns {string | undefined}
 */
export function installCommandFrom(blocks) {
  return blocks.find((block) => /(?:^|\s)npx\s+skills\s+add\s+\S+/i.test(block));
}

/** Commands a page tells the user to run, in page order, de-duplicated. */
const COMMAND_PREFIXES =
  /^(?:npx|npm|pnpm|yarn|bunx|bun|uvx|uv|pip3?|docker|git|claude|codex|open|curl|brew|deno|\/plugin)\b/i;

/**
 * Every command-looking line on a page: `npx skills add ...`, `/plugin install ...`,
 * `claude mcp add ...`. These become the gallery row's "how to add" hint, so a plugin pack or a
 * CLI install is just as visible as an `npx` recipe.
 *
 * @param {string[]} blocks
 * @param {number} [max]
 * @returns {string[]}
 */
export function commandsFrom(blocks, max = 6) {
  /** @type {string[]} */
  const commands = [];
  const seen = new Set();
  for (const block of blocks) {
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
      if (!COMMAND_PREFIXES.test(trimmed)) continue;
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      commands.push(trimmed);
      if (commands.length >= max) return commands;
    }
  }
  return commands;
}

/**
 * SKILL.md links the page prints for a plugin pack or a collection, as repo-relative paths. Links
 * that point at a different repository are dropped: they belong to an example, not to this entry.
 *
 * @param {string} html
 * @param {{ repo?: string, max?: number }} [options]
 * @returns {string[]}
 */
export function skillFileLinks(html, options = {}) {
  const { repo, max = 24 } = options;
  const source = String(html ?? '');
  /** @type {string[]} */
  const paths = [];
  const seen = new Set();
  for (const match of source.matchAll(/href\s*=\s*["']([^"']*SKILL\.md)["']/gi)) {
    const href = match[1];
    const absolute = /https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/(?:blob|tree|raw)\/[^/]+\/(.+?SKILL\.md)$/i.exec(href);
    if (absolute) {
      if (repo && `${absolute[1]}/${absolute[2]}`.toLowerCase() !== repo.toLowerCase()) continue;
      if (!seen.has(absolute[3])) {
        seen.add(absolute[3]);
        paths.push(absolute[3]);
      }
    } else {
      const relative = /^\.?\/*(.+?SKILL\.md)$/i.exec(href);
      if (relative && !seen.has(relative[1])) {
        seen.add(relative[1]);
        paths.push(relative[1]);
      }
    }
    if (paths.length >= max) break;
  }
  return paths;
}

/**
 * `<meta name="description">` or `og:description`, whichever comes first on the page.
 *
 * @param {string} html
 * @returns {string | undefined}
 */
export function metaDescription(html) {
  const source = String(html ?? '');
  /** @type {Record<string, string>} */
  const metas = {};
  for (const tag of source.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = tag[0];
    const name = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs)?.[2];
    if (!name || content === undefined) continue;
    metas[name] ??= collapse(decodeEntities(content));
  }
  for (const key of ['description', 'og:description', 'twitter:description']) {
    const value = metas[key];
    if (value) return value;
  }
  return undefined;
}

/**
 * Every `application/ld+json` payload on a page, parsed and flattened.
 *
 * @param {string} html
 * @returns {Record<string, unknown>[]}
 */
export function jsonLd(html) {
  const source = String(html ?? '');
  /** @type {Record<string, unknown>[]} */
  const nodes = [];
  for (const block of source.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(block[1].trim());
    } catch {
      continue;
    }
    for (const node of Array.isArray(parsed) ? parsed : [parsed]) {
      if (node && typeof node === 'object' && !Array.isArray(node)) nodes.push(/** @type {Record<string, unknown>} */ (node));
    }
  }
  return nodes;
}

/**
 * `https://github.com/<owner>/<repo>` -> `owner/repo`. Used wherever a page prints a repo URL.
 *
 * @param {string} url
 * @returns {string | undefined}
 */
export function githubRepoFromUrl(url) {
  const match = /https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(String(url ?? ''));
  if (!match) return undefined;
  return `${match[1]}/${match[2].replace(/\.git$/i, '')}`;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
