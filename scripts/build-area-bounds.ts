// Rebuild src/components/area-bounds.json whenever the tileset changes:
// pnpm build:area-bounds
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodeTile } from "@maplibre/mlt";
import { PMTiles } from "pmtiles";

const URL =
  process.argv[2] ??
  "https://assets.jmrecondo.com/ph-administrative-boundaries/benguet-mlt.pmtiles";
// The deepest zoom at which the tileset dropped no small polygons.
const ZOOM = 13;
const PCODE_KEY: Record<string, string> = {
  barangay: "adm4_pcode",
  city: "adm3_pcode",
  province: "adm2_pcode",
};

type Bounds = [number, number, number, number];

const lon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const lat = (y: number, z: number) => {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};
const tileX = (lng: number, z: number) =>
  Math.floor(((lng + 180) / 360) * 2 ** z);
const tileY = (lt: number, z: number) => {
  const r = (lt * Math.PI) / 180;
  return Math.floor(
    ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z,
  );
};
const round = (n: number) => Math.round(n * 1e6) / 1e6;

const tiles = new PMTiles(URL);
const header = await tiles.getHeader();
const bounds = new Map<string, Bounds>();

for (let x = tileX(header.minLon, ZOOM); x <= tileX(header.maxLon, ZOOM); x++) {
  for (
    let y = tileY(header.maxLat, ZOOM);
    y <= tileY(header.minLat, ZOOM);
    y++
  ) {
    const tile = await tiles.getZxy(ZOOM, x, y);
    if (!tile) continue;
    for (const table of decodeTile(new Uint8Array(tile.data))) {
      const key = PCODE_KEY[table.name];
      if (!key) continue;
      for (const feature of table.getFeatures()) {
        if (!feature.properties[key]) continue;
        const pcode = String(feature.properties[key]);
        const b = bounds.get(pcode) ?? [180, 90, -180, -90];
        for (const ring of feature.geometry.coordinates) {
          for (const p of ring) {
            const lng = lon(x + p.x / table.extent, ZOOM);
            const lt = lat(y + p.y / table.extent, ZOOM);
            b[0] = Math.min(b[0], lng);
            b[1] = Math.min(b[1], lt);
            b[2] = Math.max(b[2], lng);
            b[3] = Math.max(b[3], lt);
          }
        }
        bounds.set(pcode, b);
      }
    }
  }
}

const out = Object.fromEntries(
  [...bounds.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pcode, b]) => [pcode, b.map(round)]),
);
const file = resolve(import.meta.dirname, "../src/components/area-bounds.json");
writeFileSync(file, `${JSON.stringify(out, null, 0)}\n`);
console.log(`Wrote ${bounds.size} areas to ${file}`);
