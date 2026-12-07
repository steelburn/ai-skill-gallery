# AI Skill Gallery

Pre-built, versioned snapshot of the **Skill & MCP gallery** that beeCode reads. One request
(usually a `304`), no scraping of the source sites while the app is running.

<https://github.com/steelburn/ai-skill-gallery> — the working snapshot (`data/`, ~110 MiB) is
gitignored, because every refresh writes new immutable files. The **published tree** (`v1/`, ~39 MiB,
20 files) **is** committed: that is the pre-harvested data beeCode reads, served by GitHub Pages.

```
agenticskills.io ─┐
                  ├─ harvest ─ normalize ─ snapshot (immutable, precompressed) ─ serve ─ beeCode
skills.sh ────────┘                                                              (1 request)
```

## Why

The gallery used to be scraped in the app: a sitemap request, then **one detail-page request per
row the user opened**, each with an 8 s timeout and a 30 min TTL. Measured from this machine:

| Path | Cost |
| --- | --- |
| old: list + open one row | **298 ms**, and every further row another page fetch (~30–300 ms each) |
| old: skills.sh half | **+1 048 ms**, 2.96 MB of sitemaps (4 files), 38 423 URLs |
| new: list only (`index.json`, brotli) | **88 ms**, 1.3 MB on the wire, one request |
| new: full catalog (`catalog.json`, brotli) | **269 ms**, 3.0 MB on the wire, one request |
| new: warm revalidation | **5 ms**, **0 bytes** (`304`) |
| new: one item / search / healthz | 5 / 26 / 3 ms |

The upstream work is not gone, it is moved: the harvest runs offline, incrementally and politely,
and a client only ever downloads a finished snapshot.

The snapshot carries a **summary, description and install command for all 20 379 items** (20 213 of
them with an install command), so a client can paint the list from `index.json` (1.3 MB brotli) and
pull a single item (441 B) only when a row is opened. A client that wants everything up front still
reads `catalog.json` once instead of a page fetch per row.

## Quickstart

```bash
npm run harvest          # read the source sites into .cache/harvest (incremental)
npm run build            # .cache/harvest -> data/ (no network)
npm run refresh          # harvest + build
npm run serve            # http://127.0.0.1:8787
npm run verify           # hash/count/schema checks on data/
npm run publish:snapshot # copy the static subset into v1/ (committed; served by GitHub Pages)
npm run check            # syntax + 79 tests
```

First run against the live sites (379 agenticskills entries, 20 000 skills.sh entries listed):
`--max-details 900` filled 900 detail pages in **51.5 s** at concurrency 8. Rows that are not
harvested yet still appear in the catalog with `detailState: "pending"`; the next run fills them.

A full backfill is a sequence of bounded rounds, which is also how the scheduled refresh works:

```bash
npm run harvest -- --source skills.sh --max-details 2000 --budget 300   # repeat
npm run build && npm run verify                                        # pending 0 -> publish
```

The catalogue is fully backfilled as of snapshot `20261207T0507Z-bb78aa13`: 20 000 skills.sh pages
plus 379 agenticskills pages read, 0 pending, 0 failed.

## Endpoints

| Route | What it returns |
| --- | --- |
| `GET /` | service descriptor: schema, `snapshotId`, counts, route map |
| `GET /v1/manifest.json` | `snapshotId`, `generatedAt`, counts, per-source stats, file list with sizes/hashes, strong `ETag` |
| `GET /v1/catalog.json` | every item, fully materialised — one request for the whole gallery |
| `GET /v1/index.json` | light projection: `id, kind, name, source, summary, url, category, detailState` — what a list needs |
| `GET /v1/categories.json` | category index: 15 categories + `other`, with item counts, sorted by size |
| `GET /v1/categories/{category}.json` | one category's rows (~106 KB – 1.36 MB), for a browse rail |
| `GET /v1/skills.json` · `GET /v1/mcp.json` | one kind only |
| `GET /v1/sources/{source}.json` | one source only (`agenticskills`, `skills.sh`) |
| `GET /v1/items/{id}.json` | one item; `id` may be URL-encoded or its base64url form |
| `GET /v1/search?q=&kind=&source=&category=&limit=&offset=` | server-side filter, same item shape |
| `GET /healthz` | `ok`, `snapshotId`, `ageSeconds`, counts — for uptime checks |

The same catalogue is published as **static files** in `v1/`, so beeCode can run without a local
service: <https://steelburn.github.io/ai-skill-gallery/v1/manifest.json>. That tree is a subset —
there is no `/items/{id}`, no `/sources/{source}` and no `/search`, because a read-only client can
derive all three from `catalog.json`. Its `manifest.json` says so (`static: true`, a `paths` map
without `item`/`search`, `br: 0`/`gz: 0` on every file), so a client can pick the static or the
served mode from the manifest alone.

Every response carries a strong `ETag` and `Cache-Control: public, max-age=<ttl>,
stale-while-revalidate=86400`. Bodies ship as prebuilt brotli (`br`) or gzip, negotiated from
`Accept-Encoding`; nothing is compressed per request. `HEAD`, `OPTIONS` and CORS (`*`) are
supported, so a browser preview can read the same URLs.

## How it works

- **harvest** (`src/harvest.js`) — reads each source's sitemap, then each entry's page with a
  bounded concurrency, conditional requests (`If-None-Match`), retries and `Retry-After`
  handling. Every page is cached in `.cache/harvest/<source>.jsonl`; a revalidation costs ~200
  bytes. `--budget`, `--max-details`, `--max-age` and `--force` make it cron-friendly.
- **build** (`src/catalog.js`) — normalises (drops internal fields, caps lengths, refuses entries
  without an http url or a valid kind), de-duplicates by id, sorts stably, categorises (see below),
  and writes `catalog.json`, `index.json`, `skills.json`, `mcp.json`, per-source shards,
  `categories.json` + one `categories/<id>.json` per category, `manifest.json`, an append-only
  `history.jsonl`, and `.br`/`.gz` siblings for each file that shrinks.
- **categorise** (`src/lib/categorize.js`) — one category per item, always present. The source wins
  when it states one (`agenticskills.io` prints a `BreadcrumbList` with a `/category/<slug>` entry;
  retired slugs such as `databases` are folded into the live `database`), and everything else —
  all of `skills.sh`, which has no per-item taxonomy — is classified from name, repo, summary and
  description with a fixed keyword table. Deterministic: no model, no drift between runs.
- **serve** (`src/server.js`) — read-only. Loads the snapshot into memory at start, reloads when
  `manifest.json` changes on disk, and answers from memory. It never contacts a source site.

Adding another catalogue means adding one adapter in `src/sources/` (see `index.js`); nothing
else changes.

## Layout

```
src/lib/       fetch+retry+concurrency, HTML text helpers, sitemaps, ids, categorize, logger, args
src/sources/   agenticskills.js, skills-sh.js, registry
src/harvest.js cache.js catalog.js server.js types.js
src/cli/       harvest.js build.js serve.js verify.js publish.js
test/          79 tests + captured upstream fixtures (real pages from both sites)
docs/          architecture, catalog format, beeCode integration, operations
v1/            published static tree, committed and served by GitHub Pages (~39 MiB)
data/ .cache/  generated (gitignored)
```

## Docs

- [`docs/architecture.md`](docs/architecture.md) — stages, timing budget, failure modes
- [`docs/catalog-format.md`](docs/catalog-format.md) — the snapshot contract, field by field
- [`docs/integration-beecode.md`](docs/integration-beecode.md) — what beeCode has to change
- [`docs/operations.md`](docs/operations.md) — scheduled refresh, backfill, publishing, runbook

## Status

Done: harvest, snapshot, server, category index, tests, measured speed-up, and the **full detail
backfill** — 20 379 items, every one with a summary and a category, `counts.pending` 0 (snapshot
`20261207T0507Z-bb78aa13`). Every item carries one of 15 categories (`other` holds 5.1 %);
`agenticskills` categories come from the upstream breadcrumb (379/379), `skills.sh` ones are derived.
The snapshot is also **published as static files** in `v1/` and served by GitHub Pages, so beeCode
can read the pre-harvested catalogue without running this service:
<https://steelburn.github.io/ai-skill-gallery/v1/manifest.json> (20 files, 38.9 MiB, every file
hash-verified against the committed manifest).
Next: the **scheduled refresh** (documented in `docs/operations.md`, not yet wired to a scheduler)
and the client switch in beeCode.
