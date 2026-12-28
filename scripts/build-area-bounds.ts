// Rebuild src/components/area-bounds.json from the geo bundle:
// pnpm build:area-bounds
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { env } from "../src/env.ts";
import { pcodeAtLevel } from "../src/lib/psgc.ts";
import tiles from "../src/outages/crosswalk/tile-barangays.json";

type Bounds = [number, number, number, number];
interface GazetteerFile {
  barangays: { pcode: string; cityPcode: string }[];
}

const url = `${env.GEO_BUNDLE_BASE_URL.replace(/\/+$/, "")}/beacon-area-bounds.json`;
const response = await fetch(url);
if (!response.ok) {
  throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
}
const all = (await response.json()) as Record<string, Bounds>;

const gazetteerPath = resolve(
  import.meta.dirname,
  "../src/data/psgc-gazetteer.json",
);
const gazetteer = JSON.parse(
  readFileSync(gazetteerPath, "utf8"),
) as GazetteerFile;

const keep = new Set<string>();
for (const entry of [...tiles, ...gazetteer.barangays]) {
  keep.add(entry.pcode);
  keep.add(entry.cityPcode);
  const province = pcodeAtLevel(entry.cityPcode, "province");
  if (province) keep.add(province);
}

const out = Object.fromEntries(
  Object.entries(all)
    .filter(([pcode]) => keep.has(pcode))
    .sort(([a], [b]) => a.localeCompare(b)),
);
const file = resolve(import.meta.dirname, "../src/components/area-bounds.json");
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(`Wrote ${Object.keys(out).length} areas to ${file}`);
