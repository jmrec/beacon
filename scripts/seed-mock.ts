// Usage: pnpm seed:mock [--seed 1] [--days 28] [--sql-out <file>]
// (SQLITE_FILE defaults to beacon-mock.db)
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { BenecoMappingClient } from "../src/outages/adms/mapping-client.ts";
import mappingFixture from "../src/outages/adms/fixtures/barangay-mapping.json" with { type: "json" };
import { mappingResponseSchema } from "../src/outages/adms/schema.ts";
import type { Advisory } from "../src/outages/advisory/types.ts";
import { generateMockAdvisories } from "../src/outages/mock/generate.ts";
import { existingAdvisories } from "../src/outages/mock/guard.ts";
import { buildReference } from "../src/outages/areas/reach.ts";
import { computePlacements } from "../src/outages/placement.ts";
import { encodeAdvisory, encodePlacement } from "../src/outages/store/codec.ts";
import { InMemoryOutageStore } from "../src/outages/store/memory-store.ts";
import { isOpen } from "../src/outages/store/rules.ts";
import { SqliteOutageStore } from "../src/outages/store/sqlite-store.ts";
import type { PairSet, SavedPlacement } from "../src/outages/store/types.ts";
import { DEFAULT_UTILITY_ID } from "../src/outages/utilities.ts";

function flag(name: string, fallback: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at === -1 ? fallback : Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`--${name} must be a positive integer`);
    process.exit(1);
  }
  return value;
}

function pathFlag(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = process.argv[at + 1];
  if (!value || value.startsWith("--")) {
    console.error(`--${name} needs a file path`);
    process.exit(1);
  }
  return value;
}

async function fixturePairSet(now: Date): Promise<PairSet> {
  const mapping = new BenecoMappingClient({
    url: "http://offline.invalid",
    fetch: async () =>
      Response.json(mappingResponseSchema.parse(mappingFixture)),
  });
  return { pairs: await mapping.fetchPairs(), refreshedAt: now };
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlNumber(value: number | null): string {
  return value === null ? "NULL" : String(value);
}

function buildSeedSql(input: {
  pairSet: PairSet;
  advisories: readonly Advisory[];
  placements: readonly SavedPlacement[];
  coverageFrom: Date;
}): string {
  const schema = readFileSync(
    new URL("../migrations/0001_initial.sql", import.meta.url),
    "utf8",
  );
  const statements: string[] = [
    schema.trimEnd(),
    "DELETE FROM advisory_placements;",
    "DELETE FROM advisories;",
    "DELETE FROM gaps;",
    "DELETE FROM area_resolutions;",
    "DELETE FROM cause_categories;",
    "DELETE FROM pairs;",
    "DELETE FROM meta;",
  ];
  for (const pair of input.pairSet.pairs) {
    statements.push(
      `INSERT INTO pairs (feeder, barangay_id, barangay, municipality) VALUES (${sqlString(pair.feeder)}, ${sqlNumber(pair.barangayId)}, ${sqlString(pair.barangay)}, ${sqlString(pair.municipality)});`,
    );
  }
  for (const advisory of input.advisories) {
    const utilityId = advisory.utilityId ?? DEFAULT_UTILITY_ID;
    const startsAt = advisory.startsAt?.getTime() ?? null;
    const endsAt =
      advisory.endsAt?.getTime() ??
      (isOpen(advisory) ? Number.MAX_SAFE_INTEGER : startsAt);
    statements.push(
      `INSERT INTO advisories (utility_id, kind, id, state, starts_at, ends_at, data) VALUES (${sqlString(utilityId)}, ${sqlString(advisory.kind)}, ${sqlNumber(advisory.id)}, ${sqlString(advisory.state)}, ${sqlNumber(startsAt)}, ${sqlNumber(endsAt)}, ${sqlString(encodeAdvisory(advisory))});`,
    );
  }
  for (const placement of input.placements) {
    statements.push(
      `INSERT INTO advisory_placements (utility_id, kind, id, area_key, gazetteer_version, data, updated_at) VALUES (${sqlString(placement.utilityId)}, ${sqlString(placement.kind)}, ${sqlNumber(placement.id)}, ${sqlString(placement.areaKey)}, ${sqlString(placement.gazetteerVersion)}, ${sqlString(encodePlacement(placement))}, ${sqlString(placement.updatedAt.toISOString())});`,
    );
  }
  statements.push(
    `INSERT INTO meta (key, value) VALUES ('pairs_refreshed_at', ${sqlString(input.pairSet.refreshedAt.toISOString())});`,
    `INSERT INTO meta (key, value) VALUES ('coverage_start:${DEFAULT_UTILITY_ID}', ${sqlString(input.coverageFrom.toISOString())});`,
  );
  return `${statements.join("\n")}\n`;
}

const seed = flag("seed", 1);
const days = flag("days", 28);
const now = new Date();
const coverageFrom = new Date(now.getTime() - days * 24 * 3_600_000);
const sqlOut = pathFlag("sql-out");

if (sqlOut && basename(sqlOut) === "beacon.db") {
  console.error("Refusing to write SQL output to beacon.db. Choose another path.");
  process.exit(1);
}

if (sqlOut) {
  const pairSet = await fixturePairSet(now);
  const advisories = generateMockAdvisories({
    pairs: pairSet.pairs,
    now,
    seed,
    days,
  });
  const placements = await computePlacements(
    new InMemoryOutageStore(),
    buildReference(pairSet.pairs),
    pairSet.pairs,
    advisories,
    now,
  );
  writeFileSync(
    sqlOut,
    buildSeedSql({ pairSet, advisories, placements, coverageFrom }),
    "utf8",
  );
  console.log(
    `Wrote ${advisories.length} mock advisories and ${placements.length} placements (seed ${seed}, ${days} days) to ${sqlOut}.`,
  );
  console.log(
    `Apply it: wrangler d1 execute beacon-db --local --file=${sqlOut}`,
  );
  process.exit(0);
}

const file = process.env.SQLITE_FILE?.trim() || "beacon-mock.db";

if (basename(file) === "beacon.db") {
  console.error("Refusing to seed beacon.db. Use another SQLITE_FILE.");
  process.exit(1);
}
const held = existingAdvisories(file);
if (held.real) {
  console.error(
    `"${file}" holds real advisories; refusing to seed it. Use another SQLITE_FILE.`,
  );
  process.exit(1);
}
if (held.mock) {
  console.error(
    `"${file}" already holds mock data. Delete ${file} (and -shm, -wal) to re-seed.`,
  );
  process.exit(1);
}

const store = new SqliteOutageStore(file);

let pairSet = await store.loadPairs();
if (!pairSet) {
  pairSet = await fixturePairSet(now);
  await store.savePairs(pairSet);
}

const advisories = generateMockAdvisories({
  pairs: pairSet.pairs,
  now,
  seed,
  days,
});
await store.upsertAdvisories(advisories);
const placements = await computePlacements(
  store,
  buildReference(pairSet.pairs),
  pairSet.pairs,
  advisories,
  now,
);
await store.savePlacements(placements);
await store.extendCoverage(coverageFrom);
store.close();

console.log(
  `Seeded ${advisories.length} mock advisories and ${placements.length} placements (seed ${seed}, ${days} days) into ${file}.`,
);
console.log(
  `Run the app on it: SQLITE_FILE=${file} BENECO_FEED_FROZEN=true pnpm dev`,
);
