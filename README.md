# Beacon

> Disclaimer
>
> Beacon is an independent, non-commercial personal project. It is not affiliated with, endorsed by, or sponsored by any electric cooperative or distribution utility (including BENECO), [brownoutba.com](https://brownoutba.com/), [BetterGov.ph](https://bettergov.ph/), or the University of the Cordilleras.

## Overview

Beacon was the name of my group's capstone project at the University of the Cordilleras. For that project, BENECO (Benguet Electric Cooperative) was our industry partner. Benguet's electrical grid, including Baguio City, is managed by BENECO. In interviews with the cooperative, they mentioned that one of the gaps in their systems is on the customer-facing side — the public can't easily see what an outage means for their area.

The site is my solo rebuild of that idea, expanded from Benguet to **133 electric cooperatives and distribution utilities across the Philippines** to **make power outage data more accessible and easier to understand**. The name carried over — Beacon is derived from BENECO.

## How it works

Every outage on the site goes through three steps:

1. **Collect** — the Worker's Cron Trigger (`*/5 * * * *`) dispatches GitHub Actions `poll.yml`, which runs `pnpm poll:once` on Node 24. Each utility is gated by its cron `schedule` in `src/data/utilities.json`: BENECO's direct ADMS feed (`this_week` and `last_week` unscheduled and scheduled advisories) polls every 5 minutes, while the 132 nationwide utilities backed by [brownoutba.com](https://brownoutba.com/) poll every 15 minutes through a single shared fetch of `https://brownoutba.com/` (identifying `User-Agent`, conditional `ETag`/`Last-Modified` revalidation) covering both unscheduled outages and scheduled advisories. **brownoutba.com polling is paused since 3 January 2027** (`PAUSED_SOURCES` in `src/outages/utilities.ts`; delete its line to resume), so those 132 utilities show past outages only. History is never deleted, so the uptime and analytics pages can look back over months.
2. **Resolve** — turn each advisory's written area into 10-digit PSGC barangays using a national gazetteer (PSA / BetterGov `Q2_2024` PSGC) and utility-specific mappings/aliases where available. Code reads it first; where AI fallback is enabled, only the names code can't read go to an AI model, and its answer is checked: the barangay must exist, be in the named municipality, match the advisory's feeder when known, and be named in the text. Anything that fails is kept as `unresolved`. If nothing can be read for a feeder-mapped utility, every barangay on the advisory's feeder is shown, marked approximate. The poller saves the result as a pre-computed placement in D1.
3. **Display** — the Cloudflare Worker at `https://beacon.jmrecondo.com` reads the pre-computed placements (falling back to live placement when one is missing or stale), shades the affected barangays, municipalities, and provinces on the map, lists outages by status (`ongoing`, `scheduled`, `cancelled`, and `restored`), and exposes a read-only JSON API under `/api/v1` (documented at [`/docs/api`](https://beacon.jmrecondo.com/docs/api)). Outage history, CSV and analytics in the API cover BENECO only until brownoutba.com gives permission. AI assistants can look up outages through a read-only MCP server at `https://beacon.jmrecondo.com/mcp`. Areas placed by AI are labelled "AI-matched".

## Data sources

- **Outage data:** Direct utility feeds where available (such as BENECO ADMS), and [brownoutba.com](https://brownoutba.com/) for unscheduled and scheduled outage data nationwide (updates paused since 3 January 2027; past outages only).
- **Administrative codes & boundaries:** PSA / [BetterGov](https://statistics.bettergov.ph/) `Q2_2024` PSGC and NAMRIA/OCHA administrative boundaries.
- **Basemap:** [OpenFreeMap](https://openfreemap.org/) / OpenStreetMap contributors.

## Architecture

The current system is documented as a LikeC4 model in
[docs/architecture](docs/architecture/README.md). Run `pnpm c4:dev` to explore
the context, container, component, resolver, and deployment views.

- **Web** — React 19, TanStack Start/Router/Query, MapLibre GL, AG Grid, served by a Cloudflare Worker.
- **Data** — Cloudflare D1 database `beacon-db`, bound to the Worker as `DB`.
- **Poller** — GitHub Actions `poll.yml`, dispatched every five minutes by the Worker Cron Trigger; writes to D1 over its HTTP API.
- **Geo** — pre-sliced per-utility JSON on Cloudflare R2 under `assets.jmrecondo.com/ph-administrative-boundaries/q2-2024/geo/`.
- **CI/CD** — GitHub Actions `deploy.yml` checks PRs/pushes and deploys `main` after applying D1 migrations with `cf deploy`.
- **Backups** — GitHub Actions `backup.yml` exports D1 nightly at 03:00 PHT to R2 as `beacon-YYYY-MM-DD.sql.gz`.

## Local development

Requires Node 24 and pnpm 12.1.

```sh
cp .env.example .env.local   # optional; every setting is optional locally
pnpm install
pnpm exec wrangler d1 migrations apply beacon-db --local
pnpm areas:seed --sql-out /tmp/beacon-areas.sql
pnpm exec wrangler d1 execute beacon-db --local --file=/tmp/beacon-areas.sql
pnpm seed:mock --sql-out /tmp/beacon-seed.sql
pnpm exec wrangler d1 execute beacon-db --local --file=/tmp/beacon-seed.sql
pnpm dev                      # http://localhost:3000, local D1 persisted in .wrangler/state
```

`pnpm areas:seed` fills the D1 FTS5 area search catalog (`area_catalog` +
`area_catalog_fts`) from the PSGC gazetteer and active utilities, fetching
the gazetteer from `GEO_BUNDLE_BASE_URL` by default; pass `--source <dir>` to
read a local gazetteer directory. `searchAreas` queries D1 FTS5 when the
catalog is populated and falls back transparently to the in-memory gazetteer
index when D1 is unavailable, unseeded, or has no `area_catalog` table.

The Worker never polls in local dev, so seeded mock advisories stay until you run a poll or re-seed. LLM features are off without `LLM_API_KEY` in `.env.local`.

To exercise the poller locally against the remote D1 (same credentials as `poll.yml`):

```sh
CLOUDFLARE_ACCOUNT_ID=... \
CLOUDFLARE_D1_DATABASE_ID=... \
CLOUDFLARE_API_TOKEN=... \
pnpm poll:once
```

For a local SQLite copy instead (used by CLI/eval scripts, not the Worker):

```sh
SQLITE_FILE=beacon.db pnpm poll:once --local          # respects per-utility cron schedules
SQLITE_FILE=beacon.db pnpm poll:once --local --force  # polls every active utility immediately
```

### Mock data

To try the map, list, and uptime page with fake history, seed the local D1 database:

```sh
pnpm seed:mock --seed 1 --days 28 --sql-out /tmp/beacon-seed.sql
pnpm exec wrangler d1 execute beacon-db --local --file=/tmp/beacon-seed.sql
```

`pnpm seed:mock --sql-out` refuses to write to `beacon.db`. Without `--sql-out` the seeder writes a separate SQLite file (`SQLITE_FILE` or `./beacon-mock.db`) for SQLite-mode scripts and evals.

### Teaching the code new place names

When the AI places a name the code couldn't read, adding it to `src/outages/areas/aliases.json` lets code read it next time, with no AI call. To list the AI's matches that aren't aliases yet, run this against a SQLite database file (your old local `beacon.db` or a backup converted to SQLite):

```sh
SQLITE_FILE=./beacon.db pnpm pending:aliases
```

It prints entries ready to paste into `aliases.json`. Check each one before adding it.

## Provisioning Cloudflare

You need a Cloudflare account with the `jmrecondo.com` zone (for
`beacon.jmrecondo.com` and the `assets.jmrecondo.com` R2 custom domain) and a
GitHub repository with Actions enabled. Run the commands below from the repo
root with Node 24.

### 1. Create the D1 database and update both configs

```sh
pnpm install
pnpm exec wrangler login
pnpm exec wrangler d1 create beacon-db
```

The command prints a `database_id`. Replace `PLACEHOLDER_D1_DATABASE_ID` with it in **both**:

- `wrangler.jsonc` → `d1_databases[0].database_id`
- `cloudflare.config.ts` → `worker.env.DB.id`

Keep the two files in sync: `wrangler` CLI commands (migrations, export) read
`wrangler.jsonc`, while `cf deploy` reads `cloudflare.config.ts`.

Apply the schema locally and remotely:

```sh
pnpm exec wrangler d1 migrations apply beacon-db --local
pnpm exec wrangler d1 migrations apply beacon-db --remote
```

The deploy workflow also runs the remote migration step before every deploy.

Seed the D1 FTS5 area search catalog after migrating (and again after a PSGC
gazetteer refresh). Either push directly with the D1 HTTP API credentials:

```sh
CLOUDFLARE_ACCOUNT_ID=... \
CLOUDFLARE_D1_DATABASE_ID=... \
CLOUDFLARE_API_TOKEN=... \
pnpm areas:seed --remote
```

or emit idempotent SQL and apply it with Wrangler:

```sh
pnpm areas:seed --sql-out /tmp/beacon-areas.sql
pnpm exec wrangler d1 execute beacon-db --remote --file=/tmp/beacon-areas.sql
```

Add `--source <dir>` to read the gazetteer from a local directory instead of
the default `GEO_BUNDLE_BASE_URL`. Until the catalog is seeded, `searchAreas`
falls back to the in-memory gazetteer index.

### 2. Slice the geo bundle and upload it to R2

The Worker expects the national Q2_2024 PSGC files at `GEO_BUNDLE_BASE_URL`
(default `https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024`):
`beacon-psgc-gazetteer.json`, `beacon-area-bounds.json`, and optionally
`beacon-area-centroids.json`. They must already be on R2 (or pass a local
directory with `--source`).

```sh
pnpm geo:slice \
  --base-url https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024 \
  --out geo-bundle
```

This writes `geo-bundle/geo/national-index.json` and
`geo-bundle/geo/utilities/<utilityId>.json`. Upload them to the R2 bucket
behind `assets.jmrecondo.com`, preserving the `ph-administrative-boundaries/q2-2024/geo/` prefix:

```sh
BUCKET=<bucket-serving-assets.jmrecondo.com>
PREFIX=ph-administrative-boundaries/q2-2024
pnpm exec wrangler r2 object put "$BUCKET/$PREFIX/geo/national-index.json" \
  --file geo-bundle/geo/national-index.json \
  --content-type application/json --remote
for file in geo-bundle/geo/utilities/*.json; do
  pnpm exec wrangler r2 object put "$BUCKET/$PREFIX/geo/utilities/$(basename "$file")" \
    --file "$file" --content-type application/json --remote
done
```

If you use a different base URL, update `GEO_BUNDLE_BASE_URL` in both
`wrangler.jsonc` and `cloudflare.config.ts`.

### 3. Set secrets

Set the Worker secret used by its Cron Trigger to dispatch polling:

```sh
pnpm exec wrangler secret put GITHUB_DISPATCH_TOKEN
```

Use a GitHub token that can dispatch workflows in this repository (a fine-grained
personal access token scoped to the repo with **Actions: read and write**).
`GITHUB_REPO`, `GITHUB_WORKFLOW_ID`, and `GITHUB_REF` are already plain vars in
`wrangler.jsonc` and `cloudflare.config.ts`.

Add these repository secrets under **Settings → Secrets and variables → Actions**:

| Secret | Used by | Value |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | `deploy.yml`, `poll.yml`, `backup.yml` | API token with Workers Scripts: Edit, D1: Edit, and Workers Routes: Edit (plus Zone: Read if needed to resolve the zone) |
| `CLOUDFLARE_ACCOUNT_ID` | all three workflows | Account ID from the Cloudflare dashboard |
| `CLOUDFLARE_D1_DATABASE_ID` | `poll.yml` | The `database_id` from step 1 (D1 HTTP API) |
| `LLM_API_KEY` | `poll.yml` | Optional; without it the LLM resolver and cause classifier stay off |
| `LLM_PROVIDER` | `poll.yml` | Optional; default `openrouter` |
| `LLM_MODEL` | `poll.yml` | Optional; overrides the provider's default model |
| `BACKUP_S3_ENDPOINT` | `backup.yml` | R2 S3 endpoint, e.g. `https://<account-id>.r2.cloudflarestorage.com` |
| `BACKUP_S3_BUCKET` | `backup.yml` | Bucket that receives `beacon-YYYY-MM-DD.sql.gz` |
| `BACKUP_S3_REGION` | `backup.yml` | `auto` for R2 |
| `BACKUP_S3_ACCESS_KEY_ID` | `backup.yml` | R2 API token access key ID with Object Write |
| `BACKUP_S3_SECRET_ACCESS_KEY` | `backup.yml` | R2 API token secret |

### 4. Deploy

```sh
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
pnpm exec wrangler d1 migrations apply beacon-db --remote
pnpm deploy   # pnpm exec cf deploy
```

`cf deploy` builds with TanStack Start / `@cloudflare/vite-plugin` (output in
`.cloudflare/output/v1/`) and uploads the Worker. `wrangler.jsonc` and
`cloudflare.config.ts` attach the custom domain `beacon.jmrecondo.com` and the
Cron Trigger `*/5 * * * *`; the domain must be active on the same Cloudflare
account.

After this, push to `main` (or run the **Deploy** workflow manually) to use
`deploy.yml`, which runs the check job (`tsc`, `biome`, `test`, `c4:validate`,
`build`), applies migrations remotely, and runs `cf deploy`. Pull requests only
run checks.

### Optional: one-time SQLite → D1 import

If you have history in an old SQLite database, import the rows into the new D1
schema (the migration creates `advisory_placements` and the other tables first):

```sh
# 1. Open the old file with the current store so its tables match the D1 schema
#    (older advisories/gaps tables gain utility_id: 7 and 4 columns).
pnpm exec tsx -e 'import { SqliteOutageStore } from "./src/outages/store/sqlite-store.ts"; new SqliteOutageStore("beacon.db").close();'

# 2. Dump data rows with all columns present, create the D1 schema, and load them.
sqlite3 beacon.db ".dump" | grep '^INSERT INTO ' > beacon-data.sql
pnpm exec wrangler d1 migrations apply beacon-db --remote
pnpm exec wrangler d1 execute beacon-db --remote --file=beacon-data.sql
```

The first command uses the app's own SQLite migration, so old 6-column
`advisories` rows and 3-column `gaps` rows are rebuilt with `utility_id`
before dumping; the resulting INSERT statements match D1's schema. Do not
copy `beacon.db` into D1 directly. `advisory_placements` starts empty; the next
polls fill placements for new or changed advisories, and the Worker falls back
to live placement while a placement is missing or stale. `pnpm poll:once` then
keeps D1 updated every five minutes via `poll.yml`.

### Backups

`backup.yml` runs daily at `0 19 * * *` UTC (03:00 PHT) and can be dispatched
manually. It exports D1 with
`wrangler d1 export beacon-db --remote --output=beacon.sql`, gzips it to
`beacon-YYYY-MM-DD.sql.gz` using the UTC date, and PUTs it to R2 with SigV4 via
`aws4fetch` using the `BACKUP_S3_*` secrets. The access key only needs Object
Write; add a bucket lifecycle rule to delete old `beacon-` objects after, say,
30 days.

To restore from a backup:

```sh
gunzip -c beacon-YYYY-MM-DD.sql.gz > beacon.sql
pnpm exec wrangler d1 execute beacon-db --remote --file=beacon.sql
```

Restore into the same schema (or a fresh database) after checking the file.

## See the resolver in action

One real BENECO advisory, and the structured areas Beacon extracts from its free-text description.

### Raw advisory

What BENECO's API returns for one unscheduled outage. Everything the resolver needs lives inside the `area` string.

```ts
const rawOutage = {
  id: 68090,
  feeder: "Feeder 5A",
  area: "Baguio City: (parts of Bonifacio Rd. from Rex Hall), parts of Upper General Luna (along Laurel St. near BLET), Kabayanihan, Session Road (left-side going up, Upper Mabini, Assumption Rd., University of Baguio, BBCCCI, Porta Vaga, Post Office Loop, Cathedral, Barrio Fiesta, NBI), Salud Mitra (including Happy Glen Loop and Jungle Town), Lower General Luna (including SLU-LES, Notre Dame Hospital New and Old)",
  cause: "Repair and maintenance of cut high voltage line.",
  timeoff: "2026-09-03 18:44:31",
  timerestored: "2026-09-03 18:48:44",
  duration: "4Mins, 13Secs",
  status: "Restored",
  legacy_photos: [],
  latest_update: null,
  updates: [],
};
```

### Resolved areas

The resolver's output: each barangay gets a scope (whole vs. included areas) and a confidence. Here, nothing is left `unresolved`.

```json
{
  "unresolved": [],
  "municipalities": [
    {
      "id": 2,
      "name": "BAGUIO CITY",
      "scope": {
        "kind": "included",
        "barangays": [
          {
            "id": 18,
            "name": "Andres Bonifacio",
            "pcode": "PH1401102117",
            "scope": {
              "kind": "included",
              "areas": [
                "Bonifacio Rd. from Rex Hall"
              ]
            },
            "confidence": "medium"
          },
          {
            "id": 256,
            "name": "Upper General Luna",
            "pcode": "PH1401102038",
            "scope": {
              "kind": "included",
              "areas": [
                "along Laurel St. near BLET"
              ]
            },
            "confidence": "high"
          },
          {
            "id": 126,
            "name": "Kabayanihan",
            "pcode": "PH1401102142",
            "scope": {
              "kind": "whole"
            },
            "confidence": "high"
          },
          {
            "id": 221,
            "name": "Session Road",
            "pcode": "PH1401102106",
            "scope": {
              "kind": "included",
              "areas": [
                "left-side going up",
                "Upper Mabini",
                "Assumption Rd.",
                "University of Baguio",
                "BBCCCI",
                "Porta Vaga",
                "Post Office Loop",
                "Cathedral",
                "Barrio Fiesta",
                "NBI"
              ]
            },
            "confidence": "high"
          },
          {
            "id": 212,
            "name": "Salud Mitra",
            "pcode": "PH1401102094",
            "scope": {
              "kind": "included",
              "areas": [
                "Happy Glen Loop",
                "Jungle Town"
              ]
            },
            "confidence": "high"
          },
          {
            "id": 145,
            "name": "Lower General Luna",
            "pcode": "PH1401102039",
            "scope": {
              "kind": "included",
              "areas": [
                "SLU-LES",
                "Notre Dame Hospital New and Old"
              ]
            },
            "confidence": "high"
          }
        ]
      },
      "confidence": "high"
    }
  ]
}
```

## License

Beacon's source code is licensed under the [MIT License](LICENSE). Third-party outage feeds, geographic datasets, and utility trademarks remain under their own licenses and terms — see [NOTICE](NOTICE) for full attributions (`brownoutba.com` CC BY 4.0, BENECO ADMS, PSA / BetterGov PSGC & NAMRIA/OCHA boundaries, and OpenFreeMap / OpenStreetMap ODbL 1.0).

