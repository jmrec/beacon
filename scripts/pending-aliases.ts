// Usage: SQLITE_FILE=beacon.db pnpm pending:aliases
// stdout is a JSON object to paste into aliases.json; the table goes to stderr.
import { DatabaseSync } from "node:sqlite";
import aliases from "../src/outages/areas/aliases.json" with { type: "json" };
import { pendingAliases } from "../src/outages/areas/pending-aliases.ts";
import { decodeResolution } from "../src/outages/store/codec.ts";

const file = process.env.SQLITE_FILE;
if (!file) {
  console.error("Set SQLITE_FILE to the database file.");
  process.exit(1);
}
const db = new DatabaseSync(file, { readOnly: true });
const rows = db.prepare("SELECT data FROM area_resolutions").all() as {
  data: string;
}[];
db.close();

const pending = pendingAliases(
  rows.map((row) => decodeResolution(row.data)),
  aliases,
);
for (const p of pending) {
  console.error(
    `${p.count}x  "${p.mention}" -> ${p.barangay}, ${p.municipality} (${p.pcode})`,
  );
}
console.log(
  JSON.stringify(Object.fromEntries(pending.map((p) => [p.key, p.pcode])), null, 2),
);
