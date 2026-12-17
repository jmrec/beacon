# Beacon

> Disclaimer
> 
> Beacon is not affiliated with BENECO or the University of the Cordilleras.

## Overview

Beacon was the name of my group's capstone project at the University of the Cordilleras. For that project, BENECO (Benguet Electric Cooperative) was our industry partner. Benguet's electrical grid, including Baguio City, is managed by BENECO. In interviews with the cooperative, they mentioned that one of the gaps in their systems is on the customer-facing side — the public can't easily see what an outage means for their area.

The site is my own version of that idea, rebuilt as a solo project to **make BENECO's outage data more accessible and easier to understand**. The name carried over — Beacon is just derived from BENECO.

## How it works

Every outage on the site goes through three steps:

1. **Collect** — every five minutes, fetch BENECO's unscheduled and scheduled advisories for this week and last week, and keep them. History is never deleted, so the uptime page can look back over months.
2. **Resolve** — turn each advisory's written area into barangays. Code reads it first, using a list of BENECO's barangays and known place names. Only the names code can't read go to an AI model, and its answer is checked: the barangay must exist, be in the named municipality, be on the advisory's feeder, and be named in the text. Anything that fails is kept as `unresolved`. If nothing can be read, every barangay on the advisory's feeder is shown, marked approximate.
3. **Display** — shade the affected barangays, municipalities, and provinces on the map, and list the same outages by status: `ongoing`, `scheduled`, `cancelled`, and `restored`. Areas placed by AI are labelled "AI-matched".

## Architecture

The current system is documented as a LikeC4 model in
[docs/architecture](docs/architecture/README.md). Run `pnpm c4:dev` to explore
the context, container, component, resolver, and deployment views.

## Running it

Copy `.env.example` to `.env.local` (development) or `.env.production` (Docker) and fill it in. Every setting is optional: without an LLM key the AI step is off, and without `SQLITE_FILE` history is kept in memory and lost on restart.

```sh
pnpm dev                      # development server on port 3000
docker compose up -d --build  # production: one container, database on the beacon-data volume
```

### Backups

When `SQLITE_FILE` and the `BACKUP_S3_*` settings are set, the server uploads a compressed copy of the database to an S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3, MinIO) every night at about 03:00 PHT, as `beacon-YYYY-MM-DD.db.gz`. The startup log says whether backups are on.

1. Create a bucket and an access key that can only write to it (R2 "Object Write", or only `s3:PutObject` on AWS). The app never reads, lists, or deletes.
2. Set `BACKUP_S3_ENDPOINT` (a full URL), `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION` (`auto` for R2, the real region for S3 and B2), `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` in `.env.production`.
3. Add a lifecycle rule on the bucket that deletes `beacon-` objects after, say, 30 days.

### Restoring a backup

```sh
docker compose stop app
gunzip beacon-YYYY-MM-DD.db.gz && mv beacon-YYYY-MM-DD.db beacon.db
sqlite3 beacon.db "PRAGMA integrity_check"   # should print: ok

# Move the current database (and its -wal/-shm files) aside and copy the backup in.
# The container runs as the node user, so the copied file gets the right owner.
docker compose run --rm --no-deps -v "$PWD:/restore" --entrypoint sh app \
  -c 'cd /data && mkdir -p old && mv beacon.db* old/ 2>/dev/null; cp /restore/beacon.db beacon.db'

docker compose start app
```

### Mock data

To try the map, list and uptime page with fake history, seed a separate database. The seeder refuses a file that holds real advisories, or mock data already; to re-seed, delete `beacon-mock.db` (and its `-shm`, `-wal`) first.

```sh
pnpm seed:mock [--seed 1] [--days 28]   # writes SQLITE_FILE, default ./beacon-mock.db
SQLITE_FILE=beacon-mock.db BENECO_FEED_FROZEN=true pnpm dev
```

Frozen feed matters: otherwise the poller withdraws the mock advisories that are not in BENECO's feed.

### Teaching the code new place names

When the AI places a name the code couldn't read, adding it to `src/outages/areas/aliases.json` lets code read it next time, with no AI call. To list the AI's matches that aren't aliases yet, run this against a database file (a downloaded backup works):

```sh
SQLITE_FILE=./beacon.db pnpm pending:aliases
```

It prints entries ready to paste into `aliases.json`. Check each one before adding it.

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
