// Usage: pnpm seed:mock [--seed 1] [--days 28]   (SQLITE_FILE defaults to beacon-mock.db)
import { basename } from "node:path";
import { BenecoMappingClient } from "../src/outages/adms/mapping-client.ts";
import mappingFixture from "../src/outages/adms/fixtures/barangay-mapping.json" with { type: "json" };
import { mappingResponseSchema } from "../src/outages/adms/schema.ts";
import { generateMockAdvisories } from "../src/outages/mock/generate.ts";
import { existingAdvisories } from "../src/outages/mock/guard.ts";
import { SqliteOutageStore } from "../src/outages/store/sqlite-store.ts";

function flag(name: string, fallback: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at === -1 ? fallback : Number(process.argv[at + 1]);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`--${name} must be a positive integer`);
    process.exit(1);
  }
  return value;
}

const file = process.env.SQLITE_FILE?.trim() || "beacon-mock.db";
const seed = flag("seed", 1);
const days = flag("days", 28);
const now = new Date();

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
  const mapping = new BenecoMappingClient({
    url: "http://offline.invalid",
    fetch: async () =>
      Response.json(mappingResponseSchema.parse(mappingFixture)),
  });
  pairSet = { pairs: await mapping.fetchPairs(), refreshedAt: now };
  await store.savePairs(pairSet);
}

const advisories = generateMockAdvisories({
  pairs: pairSet.pairs,
  now,
  seed,
  days,
});
await store.upsertAdvisories(advisories);
await store.extendCoverage(new Date(now.getTime() - days * 24 * 3_600_000));
store.close();

console.log(
  `Seeded ${advisories.length} mock advisories (seed ${seed}, ${days} days) into ${file}.`,
);
console.log(
  `Run the app on it: SQLITE_FILE=${file} BENECO_FEED_FROZEN=true pnpm dev`,
);
