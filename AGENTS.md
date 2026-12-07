# AGENTS.md

Repository guide for AI agents working in `ai-skill-gallery`.

## What this repo is

The **upstream half** of beeCode's Skill & MCP gallery. beeCode (desktop) used to
scrape `agenticskills.io` and `skills.sh` at runtime — one sitemap request plus one
detail-page request per entry the user opened, each with an 8 s timeout. That is slow
and fragile. This service moves all of that work offline:

```
harvest  ->  normalize  ->  snapshot (versioned, precompressed)  ->  serve  ->  beeCode (1 request)
```

beeCode only ever reads a pre-built snapshot. No third-party site is contacted while a
user is using the app.

## Layout

| Path | Purpose |
| --- | --- |
| `src/lib/` | dependency-free primitives: HTTP fetch (retry/backoff/concurrency), HTML text extraction, sitemaps, id encoding, category table (`categorize.js`), logging |
| `src/sources/` | one adapter per upstream site: `agenticskills.js`, `skills-sh.js`, registry in `index.js` |
| `src/harvest.js` | list -> detail orchestration, incremental cache, budgets, progress |
| `src/catalog.js` | normalize/dedupe/validate, category index + shards, build shards + manifest + precompressed variants, `publishSnapshot()` for the static tree |
| `src/server.js` | read-only HTTP server: manifest, catalog, shards, categories, per-item detail, search, healthz |
| `src/cli/` | `harvest.js`, `build.js`, `serve.js`, `verify.js`, `publish.js` |
| `test/` | `node --test` suites plus captured upstream fixtures |
| `docs/` | architecture, catalog format, beeCode integration, operations/update schedule |
| `data/` | **generated** snapshot (gitignored) |
| `v1/` | published static subset of `data/`, committed and served by GitHub Pages |
| `.cache/` | **generated** harvest cache (gitignored) |

## Commands

```bash
npm run harvest          # fetch upstream (incremental; only new/changed pages)
npm run build            # snapshot from the harvest cache (no network)
npm run refresh          # harvest + build
npm run serve            # serve data/ on http://127.0.0.1:8787
npm run verify           # validate a built snapshot
npm run publish:snapshot # copy the static subset of a verified snapshot into v1/ (no network)
npm test                 # node:test suites
npm run check            # syntax + typecheck (tsc --checkJs) + tests
```

## Rules

- **Zero runtime dependencies.** Node >= 20, `node:` built-ins only. Do not add npm packages.
- **JavaScript with JSDoc types**, checked by `tsc --noEmit --checkJs` (`npm run check`).
- **Line endings:** everything is LF, enforced by `.gitattributes` (`* text=auto eol=lf`). Keep it
  that way; never commit CRLF. Two captured fixtures arrive as CRLF — leave them byte-identical.
- **One category per item, always.** Upstream evidence wins (`agenticskills.io` breadcrumb →
  `sourceCategory` → `CATEGORY_ALIASES`), everything else is derived by `src/lib/categorize.js` from
  name/summary/description with a fixed keyword table. Never call a model from the builder: the same
  item must land in the same category on every run. A category the source retired goes into
  `CATEGORY_ALIASES`, not into a new taxonomy entry.
- **Bump the adapter's `PARSER_VERSION` whenever parsing changes.** Records carry the version they
  were parsed with, so a `304` (same bytes) does not mean the cached extraction is still valid.
- **Never fetch upstream in the request path.** The server reads files from `data/` only.
  Harvest is the only network step and it is cron-friendly (bounded, resumable, incremental).
- **Politeness:** keep `--concurrency` low (default 6), send the identifying User-Agent, honour
  `Retry-After`, and never touch paths that `robots.txt` disallows (`/api/`, `/search`).
- Snapshot files in `data/` are immutable once written; a refresh writes a **new** `snapshotId` and
  moves the manifest pointer. `v1/` is the one exception: it is a mirror meant to be **rewritten in
  place** by `npm run publish:snapshot` (which prunes stale files), and it is committed. Run
  `npm run verify -- --data v1` before committing it; never hand-edit or partially copy the tree.
