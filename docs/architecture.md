# Architecture

## Stages

```
                 network                                   disk                    read-only
 ┌───────────────────────────────┐   ┌──────────────────────────────┐   ┌──────────────────┐
 │ harvester                     │   │ builder                      │   │ server           │
 │  sitemap -> entry list        │   │  normalize / dedupe / sort   │   │  manifest        │
 │  entry list -> detail pages   │──▶│  shards + manifest + hashes  │──▶│  catalog, shards │
 │  conditional GET, retries,    │   │  categorize (source/derived) │   │  categories      │
 │  bounded concurrency          │   │  brotli/gzip siblings        │   │  item, search    │
 └───────────────────────────────┘   │  history.jsonl               │   │  healthz         │
                                     └──────────────────────────────┘   └──────────────────┘
        .cache/harvest/*.jsonl                 data/                        any HTTP client
```

The three stages are separate commands so they can fail, run and scale independently:

| Stage | Needs network | Idempotent | Longest run (measured) |
| --- | --- | --- | --- |
| `npm run harvest` | yes | yes, incremental | ~6 pages/s; a `--budget 300` round reads ~1 900 pages |
| `npm run build` | no | yes, byte-for-byte for the same cache | ~7.5 min for 20 379 items (brotli q11 dominates; ~2 MB/s) |
| `npm run serve` | no | reads only | — |

## Why the split is the fix

The old gallery resolved everything at request time:

1. `GET sitemap.xml` — 1 request, ~230 ms, 95 KB (agenticskills) or one index plus 4 shards,
   2.96 MB, for skills.sh;
2. `GET <entry page>` **per row the user opened or installed** — ~170 ms each, 8 s timeout, and
   nothing shared between two users or two sessions.

Two problems fall out of that: latency is visible in the UI (one upstream round-trip per click,
plus a cold-cache stall on first open), and a slow or broken source site becomes a slow or broken
gallery.

Pre-materialising inverts it: the upstream cost is paid **once per refresh, off the request
path**, and every client reads a snapshot that is already normalised. What the client pays is one
conditional request (usually `304`, ~5 ms) or one brotli download of the catalog.

## Harvest design

- **Incremental cache.** One JSONL file per source holds the listing and one record per entry:
  `{id, url, fetchedAt, detailHash, etag, lastModified, detail}`. A page younger than `--max-age`
  (default 24 h) is not touched at all; an older one is revalidated with `If-None-Match` and costs
  a `304`. The cache is written temp-then-rename, so an interrupted run never corrupts it.
- **Change detection on the parsed detail**, not on the page bytes — a cosmetic layout change does
  not dirty an entry.
- **Parser versioning.** Each record is stamped with its adapter's `parserVersion`, so a change to a
  source's parsing re-reads exactly the records it produced *even when the page still answers
  `304`* — a `304` means "same bytes", not "same extraction". The stamp is a global part (× 100)
  plus each adapter's own number, so touching one adapter never re-reads the 20 000 pages of the
  other; the agenticskills category harvest cost one full pass of 379 pages and nothing more.
- **Bounded work.** `--concurrency` (default 6), `--timeout`, `--retries`, `--max-details` and
  `--budget` seconds. A run that hits its budget stops scheduling and leaves the rest pending for
  the next one; nothing is lost.
- **Failure isolation.** A failing listing falls back to the cached listing (`staleListing: true`,
  the app keeps a usable gallery). A failing page becomes `detailState: "error"` on that row only,
  keeping any detail it had before.
- **Politeness.** Identifying User-Agent, conditional requests, `Retry-After` honouring, no
  `robots.txt`-disallowed paths (`/api/`, `/search`), and a low default concurrency.
- **Preview backfill (optional, `--preview n`).** Resolves the first candidate `SKILL.md` from
  GitHub raw so an install needs no path guessing. Bounded because it is the most expensive and
  least urgent part.

## Snapshot design

- **Immutable.** A build writes a new `snapshotId` (`<UTC stamp>-<catalog hash>`). Published files
  are never rewritten in place; `history.jsonl` records every snapshot for audit.
- **Self-describing.** `manifest.json` carries counts, per-source stats, the route map and a
  sha256 + size for every file, so `npm run verify` and any client can check what they got.
- **Precompressed.** `.br` (quality 11) and `.gz` are written at build time; the server streams
  them as-is. Brotli cuts the fully enriched 20 379-item catalog from 23.5 MB to 3.0 MB, and the
  list-only `index.json` from 8.6 MB to 1.3 MB.
- **Sharded.** Full catalog, light index, per-kind, per-source and per-category shards. A client
  can start with `index.json` and fetch a shard only if it needs the long fields.
- **Categorized.** Every item carries one `category`, so the gallery can offer a browse rail without
  a second pass over the data. The source wins when it states one — `agenticskills.io` prints a
  `BreadcrumbList` with a `/category/<slug>` entry, harvested into `sourceCategory` and folded
  through `CATEGORY_ALIASES` because the site retired 17 slugs without reprinting its item pages —
  and `src/lib/categorize.js` classifies the rest (all of `skills.sh`) from name, repo, summary and
  description with a fixed, deterministic keyword table. No model call, no per-run drift; the
  category depends only on the item. `categories.json` carries the counts and
  `categories/<id>.json` the rows, so a rail click is one ~106 KB – 1.36 MB request.

## Server design

- Loads `manifest.json` + `catalog.json` into memory at start (~64 MB of JSON → a few MB of
  objects for the current size) and answers from there; no disk read per request.
- Reloads when `manifest.json`'s mtime changes (every `--refresh` ms, default 15 s) so a refresh
  lands without a restart.
- Strong `ETag` per artifact (`sha256` from the manifest) and per item; `If-None-Match` short-
  circuits to `304` before any body work.
- Encoding negotiated from `Accept-Encoding`, served from the prebuilt variants.
- No writes, no auth, no third-party calls: it can run as a sidecar, on a CDN origin, or from a
  static bucket with the same file layout.

## Failure modes

| Failure | Effect | Mitigation |
| --- | --- | --- |
| source site down during harvest | listing falls back to cache, refresh reports `error` | app keeps the previous snapshot; alert on `/healthz` age |
| one page broken | that row `detailState: "error"` | next run retries it; the row is still listed |
| refresh crashes mid-run | cache untouched (temp+rename) | rerun; work is resumable |
| build produces a bad file | `npm run verify` fails on hash/count/schema | don't publish; `manifest.json` is the last file written |
| server started before a build | `503` with a hint, `/healthz` `ok:false` | run `npm run refresh` |
| client offline | serves its cached catalog | `stale-while-revalidate` + local copy |
