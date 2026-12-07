# Integrating with beeCode

beeCode's `src/service/gallery.ts` currently scrapes both sites per session: a sitemap request,
then one detail-page request per row the user opens or installs. This document describes the
replacement: read a snapshot, keep it on disk, revalidate with one conditional request.

Nothing in the snapshot requires a protocol change — the shapes are the existing
`GalleryItem` / `GalleryDetail` types from `src/shared/protocol.ts`.

Two transports serve the same schema: the local service (`http://127.0.0.1:8787/v1/...`, every route)
and the committed static tree on GitHub Pages
(`https://steelburn.github.io/ai-skill-gallery/v1/...`, catalog/index/mcp/categories only). Read
`manifest.paths` and `manifest.static` and use what the manifest advertises — the client needs no
per-route knowledge, and a missing `paths.item` simply means "look the id up in `catalog.json`".

## 1. Client algorithm

```
boot
  ├─ read  <home>/gallery/snapshot.json      (last good catalog + etag)   → UI is instant
  └─ background: GET /v1/manifest.json  If-None-Match: <etag>
        ├─ 304  → nothing changed, done (one RTT, zero body)
        └─ 200  → GET /v1/index.json  (brotli, ~1.3 MB) or /v1/catalog.json (~3.0 MB)
                  → atomically replace snapshot.json + etag → refresh UI
```

- The list, the detail panel and the install preview all read from the local snapshot; **no
  per-row network call**.
- `detail(id)` becomes a map lookup, so opening a row is instant even offline.
- Only `/v1/items/<id>.json` needs a request at all, and only for a client that chose the light
  `index.json` instead of the full catalog.
- A category rail reads `/v1/categories.json` (1.5 KiB) once and paints from `items` counts; a click
  on a category fetches `/v1/categories/<id>.json` (~106 KB – 1.36 MB) instead of re-filtering 20 000 rows
  client-side. Because every row in `index.json` also carries `category`, the rail still works
  offline against the cached index — the shard is an optimisation, not a requirement.

## 2. Field mapping

| Snapshot `Item` | beeCode type | Notes |
| --- | --- | --- |
| `id`, `kind`, `slug`, `name`, `summary`, `url`, `source` | `GalleryItem` | direct |
| `name`, `summary`, `description`, `author`, `repo`, `installCommand`, `skillPath`, `skillFiles`, `skillUrl`, `skillPreview` | `GalleryDetail` | direct — `detail()` no longer parses HTML |
| `mcp` (`{name, transport, command?, args?, url?, env?}`) | `GalleryMcpConfig` | `transport` already `'stdio'` \| `'http'` |
| `detailState: "ready"` | detail available | `"pending"` → show the row, say the detail is not loaded yet; `"error"` → offer the site link |
| `category`, `tags` | new: category rail + tag chips | `category` is one of 15 ids or `other`, always present; `sourceCategory` is the raw upstream slug, useful for a "from <site category>" caption |
| `commands` | new: render as "how to add" | plugin packs and CLI installs become visible |
| `pack: true` | existing collection gate | `skillFiles` drives the `confirm` result of `galleryInstall` |

`GalleryListResult.refreshing` / `cached` / `stale` map onto: a background revalidation in flight,
the local file being served, and `manifest.generatedAt` older than `ttlSeconds` (or a failed
revalidation).

## 3. Adapter sketch

Drop this next to the existing `GalleryCatalog` and pick it when a gallery URL is configured
(the scraper stays as the fallback for a machine without one):

```ts
// src/service/gallerySnapshot.ts
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  GalleryDetail, GalleryItem, GalleryKind, GalleryListInput, GalleryListResult, GallerySource,
} from '../shared/protocol';

const TTL_MS = 15 * 60_000;

interface SnapshotFile {
  etag: string;
  fetchedAt: number;
  items: GalleryItem[];
}

export class SnapshotGalleryCatalog {
  private items = new Map<string, GalleryItem>();
  private etag: string | undefined;
  private fetchedAt = 0;
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly origin: string,          // e.g. https://gallery.example.internal
    private readonly cachePath: string,       // <home>/gallery/snapshot.json
    private readonly log?: { warn: (e: string, f?: unknown) => void },
  ) {}

  /** Cold start: read the local copy first, then revalidate in the background. */
  async init(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.cachePath, 'utf8')) as SnapshotFile;
      this.apply(saved.items, saved.etag, saved.fetchedAt);
    } catch {
      // No local copy: the first list() waits for the network.
    }
    void this.revalidate();
  }

  async list(input: GalleryListInput): Promise<GalleryListResult> {
    if (!this.items.size) await this.revalidate();
    else if (Date.now() - this.fetchedAt > TTL_MS) void this.revalidate();

    const needle = input.query?.trim().toLowerCase();
    const rows = [...this.items.values()].filter(
      (item) =>
        (!input.kind || item.kind === input.kind) &&
        (!input.source || (item.source ?? 'agenticskills') === input.source) &&
        (!needle || `${item.name} ${item.slug} ${item.summary ?? ''}`.toLowerCase().includes(needle)),
    );
    return {
      items: rows,
      total: rows.length,
      cached: true,
      refreshing: Boolean(this.refreshing),
      fetchedAt: this.fetchedAt,
      stale: Date.now() - this.fetchedAt > TTL_MS,
    };
  }

  /** Everything was materialised by the gallery: no page fetch, no HTML parsing. */
  async detail(id: string): Promise<GalleryDetail> {
    const item = this.items.get(id);
    if (!item) throw new Error(`unknown gallery item "${id}"`);
    if (item.detailState === 'pending') throw new Error('detail not loaded yet');
    const full = item as GalleryItem & Partial<GalleryDetail>;
    return {
      item,
      name: full.name ?? item.name,
      summary: full.summary ?? '',
      description: full.description ?? full.summary ?? '',
      author: full.author,
      repo: full.repo,
      installCommand: full.installCommand,
      skillPath: full.skillPath,
      skillFiles: full.skillFiles,
      skillUrl: full.skillUrl,
      skillPreview: full.skillPreview,
      mcp: full.mcp,
    };
  }

  private async revalidate(): Promise<void> {
    this.refreshing ??= (async () => {
      try {
        const head = await fetch(`${this.origin}/v1/manifest.json`, {
          headers: this.etag ? { 'if-none-match': this.etag } : {},
        });
        if (head.status === 304) {
          this.fetchedAt = Date.now();
          return;
        }
        if (!head.ok) throw new Error(`manifest ${head.status}`);
        const response = await fetch(`${this.origin}/v1/catalog.json`, {
          headers: { 'accept-encoding': 'br, gzip' },
        });
        if (!response.ok) throw new Error(`catalog ${response.status}`);
        const body = (await response.json()) as { items: GalleryItem[] };
        this.apply(body.items, response.headers.get('etag') ?? '', Date.now());
        await this.persist();
      } catch (error) {
        this.log?.warn('gallery snapshot refresh failed', { error: String(error) });
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  private apply(items: GalleryItem[], etag: string, fetchedAt: number): void {
    this.items = new Map(items.map((item) => [item.id, item]));
    this.etag = etag || undefined;
    this.fetchedAt = fetchedAt;
  }

  private async persist(): Promise<void> {
    const payload: SnapshotFile = { etag: this.etag ?? '', fetchedAt: this.fetchedAt, items: [...this.items.values()] };
    await mkdir(dirname(this.cachePath), { recursive: true });
    await writeFile(`${this.cachePath}.tmp`, JSON.stringify(payload), 'utf8');
    await rename(`${this.cachePath}.tmp`, this.cachePath);
  }
}
```

Wiring it in is a factory where `GalleryCatalog` is constructed today:

```ts
const galleryUrl = settings.galleryUrl ?? process.env.BEECODE_GALLERY_URL;
const catalog = galleryUrl
  ? await new SnapshotGalleryCatalog(galleryUrl, join(home, 'gallery', 'snapshot.json'), log).init()
  : new GalleryCatalog(home, log);   // legacy scraper, fallback
```

## 4. What changes for the user

| | before | after |
| --- | --- | --- |
| open the gallery | sitemap round-trip, sometimes a stall | local file, instant |
| opening a row | detail-page fetch (8 s timeout on a bad day) | in-memory lookup |
| offline | empty gallery | last snapshot |
| a source site down | broken gallery | unaffected |
| install | resolve repo/path from the page at click time | all of it already in the snapshot |

## 5. Cut-over checklist

1. Stand up the gallery service (`npm run refresh && npm run serve`, or publish `data/` behind a
   CDN) and point `BEECODE_GALLERY_URL` at it.
2. Run both catalogs side by side for a release and compare row counts per source (the snapshot
   covers everything the sitemaps list; the scraper sees the same set).
3. Check the four install paths against the snapshot: single skill (`npx skills add`), nested skill
   (`skillPath`), plugin pack (`pack` + `skillFiles` → confirm gate), MCP (`mcp.transport`).
4. Only then remove the scraping code — or keep it as the no-URL fallback, which is the cheaper
   option and what the sketch above assumes.
