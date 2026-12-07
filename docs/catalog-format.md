# Catalog format (`ai-skill-gallery/v1`)

Markdown is not involved here: the snapshot is JSON, plus the same bytes precompressed. This is
the whole client contract — everything a gallery UI needs is in one file.

## Files

| File | Content |
| --- | --- |
| `manifest.json` | snapshot identity, counts, per-source stats, route map, file hashes |
| `catalog.json` | `{ schema, items: Item[] }` — the complete catalog |
| `index.json` | `{ schema, items: IndexItem[] }` — light projection for fast list rendering |
| `skills.json` | `{ schema, kind: "skill", items }` |
| `mcp.json` | `{ schema, kind: "mcp", items }` |
| `sources/<source>.json` | `{ schema, source, items }` |
| `categories.json` | `{ schema, total, categories: Category[] }` — the category index, counts only |
| `categories/<category>.json` | `{ schema, category, label, total, items: IndexItem[] }` — one browse view per category |
| `history.jsonl` | append-only audit log, one line per built snapshot |

Every file except `history.jsonl` also exists as `<file>.br` and `<file>.gz` — but only when the
compressed copy is actually **smaller**. A category shard with a handful of rows can compress
*larger*, so the builder skips that variant, reports its size as `0` in the manifest, and the client
falls back to `identity`.

## `manifest.json`

```json
{
  "schema": "ai-skill-gallery/v1",
  "schemaVersion": 1,
  "snapshotId": "20261207T0507Z-bb78aa13",
  "generatedAt": "2026-12-07T05:07:48.676Z",
  "etag": "\"<40 hex>\"",
  "ttlSeconds": 900,
  "counts": {
    "total": 20379, "skill": 20201, "mcp": 178,
    "withSummary": 20379, "withInstall": 20213, "withPreview": 0,
    "pending": 0, "failed": 0,
    "withSourceCategory": 379,
    "byCategory": { "productivity": 3206, "marketing": 2005, "design": 1829, "agents": 1774, "other": 1043 }
  },
  "sources": [{ "sourceId": "agenticskills", "listedAt": "...", "items": 379, "details": 379, "pending": 0, "failed": 0 }],
  "paths": {
    "self": "/v1/manifest.json", "catalog": "/v1/catalog.json", "index": "/v1/index.json",
    "skills": "/v1/skills.json", "mcp": "/v1/mcp.json",
    "source": "/v1/sources/{source}.json", "item": "/v1/items/{id}.json",
    "categories": "/v1/categories.json", "category": "/v1/categories/{category}.json",
    "search": "/v1/search?q={query}&category=&kind=&source=&limit="
  },
  "files": [{ "path": "/v1/catalog.json", "bytes": 23481610, "br": 2982427, "gz": 4192800, "sha256": "..." }]
}
```

`counts.pending` / `counts.failed` describe how much of the catalog is not enriched yet; they are
progress metrics, not errors in the snapshot. `counts.byCategory` is the same numbers as
`categories.json`, and `counts.withSourceCategory` counts the items whose category came from the
source page rather than from the classifier.

## `Item`

Required fields are always present; the rest appear once the entry's page has been read.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | `skill:<slug>`, `mcp:<slug>`, or `skill:skills.sh/<owner>/<repo>/<skill>` — one id space for both sources |
| `kind` | `"skill"` \| `"mcp"` | which half of the gallery |
| `slug` | string | source-side identifier (`generate-lut`, `vercel-labs/skills/find-skills`) |
| `name` | string | display name |
| `url` | string | canonical page on the source site (always `http(s)`) |
| `source` | `"agenticskills"` \| `"skills.sh"` | origin |
| `summary` | string? | one line, ≤ 240 chars — safe for a list row |
| `description` | string? | plain text, ≤ 1 200 chars |
| `author` | string? | publisher / author as printed |
| `repo` | string? | `owner/repo` when the page names one |
| `installCommand` | string? | the command a user runs to add it (`npx skills add …`, `/plugin marketplace add …`) |
| `commands` | string[]? | every runnable line the page shows, ≤ 6, page order |
| `skillName` | string? | name the install command pins |
| `skillPath` | string? | folder the playbook lives in, when the recipe pins one |
| `skillFiles` | string[]? | member `SKILL.md` paths — present for a plugin pack / collection |
| `pack` | `true`? | the entry bundles several skills; do not show a single-skill preview |
| `skillUrl` | string? | the resolved raw `SKILL.md` |
| `skillPreview` | string? | first ~40 lines / 1 500 chars of it |
| `mcp` | object? | `{ name, command?, args?, url?, env? }` — a runnable server definition |
| `category` | string | one of the 15 category ids, or `other` — always present, see [Categories](#categories) |
| `sourceCategory` | string? | the upstream category slug exactly as the page states it, before alias folding |
| `tags` | string[]? | the page's keyword chips, ≤ 12 (agenticskills only) |
| `detailState` | `"ready"` \| `"pending"` \| `"error"` | whether the page has been read |
| `detailFetchedAt` | string? | ISO timestamp of the read |

### Examples

```json
{
  "id": "skill:generate-lut", "kind": "skill", "slug": "generate-lut", "name": "Generate LUT",
  "url": "https://agenticskills.io/skills/generate-lut", "source": "agenticskills",
  "summary": "Turns a color-grading request into a validated .cube LUT, with before/after previews.",
  "author": "kaiyihe699-max", "repo": "kaiyihe699-max/codex-skills",
  "installCommand": "npx skills add kaiyihe699-max/codex-skills", "skillName": "generate-lut",
  "commands": ["npx skills add kaiyihe699-max/codex-skills"],
  "detailState": "ready", "detailFetchedAt": "2026-12-07T02:39:02.914Z"
}
```

```json
{
  "id": "mcp:notion", "kind": "mcp", "slug": "notion", "name": "Monday.com MCP Server",
  "url": "https://agenticskills.io/mcp/notion", "source": "agenticskills",
  "summary": "AI agents interact with monday.com boards, items, and workflows.",
  "mcp": { "name": "monday-mcp", "url": "https://mcp.monday.com/mcp" },
  "detailState": "ready"
}
```

```json
{
  "id": "skill:dotnet-agent-skills", "kind": "skill", "name": "Dotnet AI", "pack": true,
  "author": "dotnet", "repo": "dotnet/skills",
  "installCommand": "/plugin marketplace add dotnet/skills",
  "commands": ["/plugin marketplace add dotnet/skills", "/plugin install dotnet-ai@dotnet-agent-skills", "open https://github.com/dotnet/skills/tree/main/plugins/dotnet-ai"],
  "skillFiles": ["plugins/dotnet-ai/skills/build-dotnet-app/SKILL.md", "plugins/dotnet-ai/skills/test-dotnet-app/SKILL.md"],
  "detailState": "ready"
}
```

## Categories

One category per item, always present, so a gallery can offer a browse rail without a second pass
over the catalog. Two forms of evidence, in this order:

1. **The source states it.** `agenticskills.io` prints a `BreadcrumbList` with a `/category/<slug>`
   entry on every detail page. That slug is kept verbatim as `sourceCategory` and folded through
   `CATEGORY_ALIASES` into a live id — the site retired 17 of its slugs without reprinting the item
   pages, so 143 items still name a category page that now 404s (`databases` → `database`,
   `cloud-infrastructure` → `devops`, …).
2. **Derived otherwise.** `skills.sh` has no per-item taxonomy (its `/topic/` pages cover 89 of
   20 000 skills), so `src/lib/categorize.js` classifies from name, repo, summary and description
   with a fixed keyword table: name and slug weigh most, repo noise (`agent-skills`,
   `claude-skills`) is stripped, and matching is word-boundary + stemmed (`test`, `tests`, `testing`
   all hit; `art` never hits `artist`). No model, no randomness — the same item always lands in the
   same category.

`other` is a real bucket, not a dumping ground: `verify` warns when it exceeds 15 % of the catalog,
and it can be filtered like any other id.

### `categories.json`

```json
{
  "schema": "ai-skill-gallery/v1",
  "total": 20379,
  "categories": [
    { "id": "productivity", "label": "Productivity", "items": 3206, "skills": 3199, "mcp": 7, "upstream": true }
  ]
}
```

`upstream` marks the categories the source site itself serves (`agenticskills.io/category/<id>`);
the others exist only in this snapshot. The list is sorted by `items` descending — the order a rail
should use. `other` is listed only when the catalog actually has items in it.

### `categories/<category>.json`

```json
{ "schema": "ai-skill-gallery/v1", "category": "design", "label": "Design", "total": 1829,
  "items": [
    { "id": "skill:stitch-skills", "kind": "skill", "name": "Stitch Skills", "source": "agenticskills",
      "summary": "…", "url": "https://agenticskills.io/skills/stitch-skills", "category": "design",
      "detailState": "ready" }
  ] }
```

Same `IndexItem` rows as `index.json`, already filtered: ~106 KB – 1.36 MB raw instead of 8.6 MB, so a
click on the rail costs one small request instead of a full catalog download.

## The published static tree

`npm run publish:snapshot` writes a subset of the snapshot to `v1/`, which is committed and served
by GitHub Pages (`https://steelburn.github.io/ai-skill-gallery/v1/...`). It keeps the schema and the
`files`/`counts` shape, with the differences below — all of them visible in the manifest, so a
client switches on `manifest.static` instead of guessing.

| | served snapshot (`data/`) | published tree (`v1/`) |
| --- | --- | --- |
| `manifest.static` | absent | `true` |
| `files[].br` / `.gz` | brotli/gzip size, `0` when compression does not help | always `0` — Pages compresses per request |
| `paths` | `item`, `search`, `source` included | only `manifest`, `catalog`, `index`, `mcp`, `categories`, `category` |
| `published` | absent | `{ directory, snapshot, generatedAt, files, bytes }` |

Item lookup in static mode is a map lookup over `catalog.json`: there is no per-item file to fetch.
`v1/manifest.json` lists exactly the files the tree contains, so `npm run verify -- --data v1` and a
client-side hash check work unchanged.

## `IndexItem`

`{ id, kind, name, source, summary?, url, category, detailState }` — the fields a list row renders,
nothing else. `category` is always present (`other` when nothing matched).

## Responses

- `/v1/catalog.json`, `/v1/index.json`, `/v1/skills.json`, `/v1/mcp.json`,
  `/v1/sources/<source>.json`, `/v1/categories.json`, `/v1/categories/<category>.json` → the file
  content as written. An unknown category is a `404`, not an empty list.
- `/v1/items/<id>.json` → one `Item`. `<id>` is either URL-encoded
  (`skill%3Agenerate-lut`) or base64url (`c2tpbGw6Z2VuZXJhdGUtbHV0`).
- `/v1/search?q=&kind=&source=&category=&limit=&offset=` →
  `{ schema, snapshotId, total, count, items: Item[] }`. `total` is the whole match count,
  `count` the page size. `limit` defaults to 50, is capped at 500; terms are AND-ed substrings over
  name/slug/summary/author/repo/id. `category` narrows to one category id, so a rail click can be
  served by search alone.

## Compatibility rules

1. `schema` is `ai-skill-gallery/v1`; a client must refuse an unknown value.
2. New optional fields may be added at any time — clients must ignore unknown fields.
3. `id` is stable across snapshots (it derives from the source slug), so local state keyed by `id`
   survives a refresh.
4. Removed entries simply disappear from a later snapshot; a client that still holds the old one
   should tolerate a `404` from `/v1/items/<id>.json`.
