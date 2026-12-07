# Operations

The service has three moving parts: a **refresh job** (harvest + build), a **published snapshot**,
and a **read-only server**. Only the refresh job touches the source sites.

## Scheduled refresh (planned, not yet wired)

The pipeline is already shaped for it: incremental, resumable, bounded, and idempotent. Wiring a
scheduler is the last step and does not need code changes.

### Option A — cron / Task Scheduler on a box

```bash
# every 6 hours: refresh, verify, publish
17 */6 * * *  cd /srv/ai-skill-gallery \
  && npm run harvest -- --concurrency 6 --max-age 24 --budget 1800 >> /var/log/gallery.log 2>&1 \
  && npm run build >> /var/log/gallery.log 2>&1 \
  && npm run verify >> /var/log/gallery.log 2>&1 \
  && rsync -a --delete data/ /srv/www/gallery/
```

`--budget 1800` caps a run at 30 minutes: whatever is left stays pending and the next run
continues. `--max-age 24` revalidates each page once a day; raise it to shrink the network cost,
lower it for fresher numbers.

### Option B — GitHub Actions

```yaml
on:
  schedule: [{ cron: '17 */6 * * *' }]
  workflow_dispatch:
jobs:
  refresh:
    runs-on: ubuntu-latest
    permissions: { contents: write }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: actions/cache@v4          # the harvest cache is what makes this incremental
        with: { path: .cache/harvest, key: harvest-${{ github.run_id }}, restore-keys: harvest- }
      - run: npm run harvest -- --concurrency 6 --budget 1500 --preview 200
      - run: npm run build
      - run: npm run verify
      - run: npm run publish:snapshot          # data/ -> v1/, the tree Pages serves
      - run: |
          git config user.name  github-actions[bot]
          git config user.email 41898282+github-actions[bot]@users.noreply.github.com
          git add v1
          git commit -m "Refresh the published snapshot" || true
          git push
```

The committed `v1/` tree *is* the published catalogue: GitHub Pages (source: `main`, folder `/`)
serves it at `/v1/...`, which is the same schema the service serves. Pages compresses per request,
so the tree carries no `.br`/`.gz` siblings, and `/v1/items/<id>.json` and `/v1/search` do not exist
there — a client then downloads `catalog.json` and does both in memory, which is exactly what
`docs/integration-beecode.md` describes. If committing ~39 MiB per refresh becomes a problem, the
same tree can be uploaded with `actions/upload-pages-artifact` instead; only the transport changes.

### Backfill of unharvested rows

A fresh catalogue starts out unenriched. Fill it over successive bounded rounds:

```bash
npm run harvest -- --max-age 24 --max-details 4000 --budget 300
npm run build && npm run verify
```

`manifest.counts.pending` is the progress metric; it reaches 0 when every listed entry has been
read at least once. Measured throughput is ~6 pages/s at the default concurrency 6, so a
`--budget 300` round reads roughly 1 800–1 900 pages — the full 20 379-entry catalogue took two
hours of wall clock spread over such rounds. Rounds are resumable: an interrupted run keeps every
page it already read.

Detail reads are also the only thing that grows the catalogue, so watch the `catalog.json` entry in
`manifest.files`: fully enriched it is 3.0 MB brotli (23.5 MB raw) and the list-only `index.json` is
1.3 MB brotli. A client that only needs the list should read `index.json` plus `/v1/items/<id>.json`
on demand rather than pulling the whole catalogue.

## Freshness

| Signal | Where | Healthy |
| --- | --- | --- |
| snapshot age | `GET /healthz` → `ageSeconds` | < 2× the refresh interval |
| catalog size | `/healthz` → `counts.total` | not falling run over run |
| enrichment progress | `counts.pending` / `counts.withSummary` | pending trending down |
| per-source failure | `manifest.sources[].error`, `staleListing` | absent |
| broken rows | `counts.failed` | 0, and not growing |
| classifier coverage | `counts.byCategory.other` / `counts.total` | < 15 % — `verify` warns above that |
| upstream split | `counts.withSourceCategory` | does not collapse (379 today) |

A refresh never deletes data it could not read: a failing listing keeps the previous one
(`staleListing: true`) and a failing page keeps its old detail with `detailState: "error"`.

## Publishing a snapshot

1. `npm run refresh` — harvest + build.
2. `npm run verify` — hashes, sizes, counts, schema, id round-trips, and the category index (every
   category shard must agree with `categories.json`, and no item may wear a category the index does
   not list). **Must exit 0.**
3. `npm run publish:snapshot` — copy the static subset into `v1/`, commit it and push. GitHub Pages
   serves it at <https://steelburn.github.io/ai-skill-gallery/v1/manifest.json>, which is what
   beeCode falls back to when it has no local service.
4. The server picks up the new `manifest.json` within `--refresh` ms (default 15 s); clients see a
   new `ETag` and revalidate on their next poll.

### What `publish:snapshot` does

It publishes an **already verified** snapshot: no network, no rebuild, ~2 s for 39 MiB.

| | |
| --- | --- |
| copied | `catalog.json`, `index.json`, `mcp.json`, `categories.json`, `categories/<id>.json` |
| dropped | `.br`/`.gz` (Pages compresses per request), `skills.json` and `sources/*.json` (projections of `catalog.json`) |
| written | `manifest.json` (`static: true`, `published` block) and `.nojekyll` |
| pruned | every file this run did not put there — a retired category must not stay fetchable |
| guarded | each file is re-hashed against the manifest; a mismatch aborts before anything is replaced |

Exactly one directory (`v1/`) is written, so a refresh replaces it in place instead of adding a
snapshot per run. That trades audit history for repository size: every push of a changed `v1/`
starts a new blob set in git (~39 MiB of JSON, which does not compress well across snapshots), so
the repository grows with every refresh rather than with every file. If that becomes a problem, the
snapshot can be published as a Pages *artifact* instead of a commit — the tree is identical, only
the transport changes.

GitHub Pages must be set to **branch `main`, folder `/`** (not `/v1`), because the manifest and the
client refer to paths as `/v1/...`. The repository root carries a `.nojekyll` so Pages serves the
JSON as-is.

`data/history.jsonl` accumulates one line per snapshot — cheap audit trail for "what did we serve
on date X".

## Rollback

Snapshots are immutable, so a rollback is a copy:

```bash
# keep the last few snapshots
rsync -a data/ snapshots/$(jq -r .snapshotId data/manifest.json)/
# roll back
rsync -a --delete snapshots/<previous-snapshot-id>/ data/
```

The server reloads on the next mtime check; clients revalidate and get the older content.

## Politeness budget

Measured cost of one full refresh against the live sites:

| Source | Requests | Data |
| --- | --- | --- |
| agenticskills | 1 sitemap (95 KB) + 379 pages | ~0.5 MB of records |
| skills.sh | 1 sitemap index + 4 shards (2.96 MB) + N pages | ~30 KB per page, 34.3 MB of records fully backfilled |

Defaults that keep this defensible: identifying User-Agent, `--concurrency 6`, conditional
requests on every revalidation, `Retry-After` honoured, exponential backoff, `robots.txt`
disallowed paths (`/api/`, `/search`) never touched, and `--max-age 24` so a page is read once a
day at most. `npm run harvest` is safe to kill at any point.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `no snapshot built yet` (503) | server started before a build | `npm run refresh` |
| `counts.pending` stuck | budget/max-details reached each run | raise `--max-details`, run more often |
| `staleListing: true` in the log | sitemap fetch failed | check the source site; the gallery keeps serving the cached list |
| every row `detailState: "error"` | source site rejecting the crawler | check the User-Agent / rate limit; `--concurrency 2 --timeout 20000` |
| catalog shrank a lot | a source changed its URL scheme | compare `manifest.sources[].items` with the previous snapshot's `history.jsonl` entry |
| `verify` fails on a hash | partial copy or a hand-edited file | rebuild from the cache: `npm run build` |
