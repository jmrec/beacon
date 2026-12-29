import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AreaBoundsMap,
  type AreaCentroids,
  buildNationalGeoIndex,
  buildUtilityGeoSlice,
  type NationalGeoIndex,
  type PsgcGazetteer,
  type UtilityGeoSlice,
} from "../src/outages/geo-bundle.ts";
import {
  listActiveUtilities,
  type UtilityConfig,
} from "../src/outages/utilities.ts";

export function buildGeoSlices(input: {
  gazetteer: PsgcGazetteer;
  bounds: AreaBoundsMap;
  centroids?: AreaCentroids | null;
  utilities?: readonly UtilityConfig[];
}): { nationalIndex: NationalGeoIndex; utilities: Record<string, UtilityGeoSlice> } {
  const utilities = (input.utilities ?? listActiveUtilities()).filter(
    (utility) => utility.active,
  );
  const nationalIndex = buildNationalGeoIndex(
    input.gazetteer,
    input.bounds,
    utilities,
  );
  const slices: Record<string, UtilityGeoSlice> = {};
  for (const utility of utilities) {
    slices[utility.id] = buildUtilityGeoSlice(
      utility,
      input.gazetteer,
      input.bounds,
      input.centroids ?? null,
    );
  }
  return { nationalIndex, utilities: slices };
}

function argValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function loadJson(
  source: { dir: string } | { baseUrl: string },
  file: string,
  optional = false,
): Promise<unknown | null> {
  if ("dir" in source) {
    try {
      return JSON.parse(await readFile(path.join(source.dir, file), "utf8"));
    } catch (error) {
      if (optional) return null;
      throw error;
    }
  }
  const url = `${source.baseUrl.replace(/\/+$/, "")}/${file}`;
  const response = await fetch(url);
  if (!response.ok) {
    if (optional) return null;
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  return response.json();
}

async function main(argv: readonly string[]): Promise<void> {
  const outDir = argValue(argv, "--out") ?? "geo-bundle";
  const sourceDir = argValue(argv, "--source") ?? process.env.GEO_SOURCE_DIR;
  const baseUrl = argValue(argv, "--base-url") ?? process.env.GEO_BUNDLE_BASE_URL;
  if (!sourceDir && !baseUrl) {
    throw new Error(
      "Provide --source <dir> or --base-url <url> (or set GEO_SOURCE_DIR / GEO_BUNDLE_BASE_URL)",
    );
  }
  const source = sourceDir ? { dir: sourceDir } : { baseUrl: baseUrl as string };
  const [gazetteer, bounds, centroids] = await Promise.all([
    loadJson(source, "beacon-psgc-gazetteer.json") as Promise<PsgcGazetteer>,
    loadJson(source, "beacon-area-bounds.json") as Promise<AreaBoundsMap>,
    loadJson(source, "beacon-area-centroids.json", true) as Promise<
      AreaCentroids | null
    >,
  ]);
  const { nationalIndex, utilities } = buildGeoSlices({
    gazetteer,
    bounds,
    centroids,
  });
  const geoDir = path.join(outDir, "geo");
  const utilitiesDir = path.join(geoDir, "utilities");
  await mkdir(utilitiesDir, { recursive: true });
  await writeFile(
    path.join(geoDir, "national-index.json"),
    JSON.stringify(nationalIndex),
  );
  for (const [id, slice] of Object.entries(utilities)) {
    await writeFile(
      path.join(utilitiesDir, `${id}.json`),
      JSON.stringify(slice),
    );
  }
  console.log(
    `Wrote geo/national-index.json and ${Object.keys(utilities).length} utility slices to ${outDir}`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
