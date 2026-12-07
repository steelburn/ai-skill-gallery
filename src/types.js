/**
 * Shared shapes. Plain JSDoc so the service stays dependency-free while `tsc --checkJs` still
 * verifies every producer and consumer.
 */

/** @typedef {'skill' | 'mcp'} Kind */
/** @typedef {'agenticskills' | 'skills.sh'} SourceId */
/** @typedef {'ready' | 'pending' | 'error'} DetailState */

/**
 * One MCP server definition, normalised from whatever the page printed (JSON block or CLI line).
 * `transport` matches the field beeCode's `GalleryMcpConfig` expects.
 *
 * @typedef {object} McpConfig
 * @property {string} name
 * @property {'stdio' | 'http'} transport
 * @property {string} [command]
 * @property {string[]} [args]
 * @property {string} [url]
 * @property {Record<string, string>} [env]
 */

/**
 * A catalog entry. Everything below `summary` is what the harvest pre-materialises so a client
 * never has to open an upstream page: this is the whole point of the snapshot.
 *
 * @typedef {object} CatalogItem
 * @property {string} id            `skill:<slug>` | `mcp:<slug>` | `skill:skills.sh/<owner>/<repo>/<skill>`
 * @property {Kind} kind
 * @property {string} slug
 * @property {string} name
 * @property {string} url           canonical page on the source site
 * @property {SourceId} source
 * @property {string} [summary]     one line, safe for a list row
 * @property {string} [description] longer text, still plain text
 * @property {string} [author]
 * @property {string} [repo]        `owner/repo` when the page names it
 * @property {string} [installCommand]
 * @property {string[]} [commands]     every runnable line the page shows, in order
 * @property {string} [skillName]   name the install command pins
 * @property {string} [skillPath]   folder the playbook lives in, when the recipe pins one
 * @property {string[]} [skillFiles] SKILL.md paths for a plugin pack or a collection
 * @property {boolean} [pack]       true when the entry is a bundle of several skills
 * @property {string[]} [skillMarkdownUrls] candidates for the SKILL.md, most specific first
 * @property {string} [skillUrl]    the candidate that answered
 * @property {string} [skillPreview] first lines of that SKILL.md
 * @property {string} [category]     category id: upstream where the source prints one, else derived
 * @property {string} [sourceCategory] the slug the source page itself printed, kept verbatim
 * @property {string[]} [tags]       upstream keyword chips, when the page prints them
 * @property {McpConfig} [mcp]
 * @property {DetailState} [detailState]
 * @property {string} [detailError]
 * @property {string} [detailFetchedAt]
 * @property {string} [firstSeenAt]
 * @property {string} [lastSeenAt]
 */

/**
 * A harvest adapter, one per upstream site.
 *
 * @typedef {object} SourceAdapter
 * @property {SourceId} sourceId
 * @property {string} label
 * @property {string} origin
 * @property {(read: (url: string) => Promise<string>) => Promise<{ sitemaps: string[], items: CatalogItem[] }>} collect
 * @property {(html: string, item: CatalogItem) => Partial<CatalogItem>} parseDetail
 * @property {number} [parserVersion] own parser generation; bump to re-read only this source
 */

export {};
