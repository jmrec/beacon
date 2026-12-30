// Usage: pnpm areas:seed [--source <dir> | --base-url <url>] (--sql-out <file> | --remote)
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AreaCatalogRow,
  buildAreaCatalogRows,
} from "../src/outages/area-search.ts";
import type { PsgcGazetteer } from "../src/outages/geo-bundle.ts";
import {
  createHttpD1Executor,
  type D1Executor,
  type D1Statement,
} from "../src/outages/store/d1-store.ts";
import { listActiveUtilities } from "../src/outages/utilities.ts";

const DEFAULT_BASE_URL =
  "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024";
const MAX_BOUND_PARAMS = 90;
const COLUMNS_PER_ROW = 10;
const ROWS_PER_INSERT = Math.floor(MAX_BOUND_PARAMS / COLUMNS_PER_ROW);
const BATCH_STATEMENTS = 50;
const INSERT_COLUMNS =
  "pcode, level, primary_label, secondary_label, tertiary_label, folded_primary, folded_place, utility_ids, rank_bonus, seed_batch";
const UPSERT_CLAUSE =
  "ON CONFLICT(pcode) DO UPDATE SET level=excluded.level, primary_label=excluded.primary_label, secondary_label=excluded.secondary_label, tertiary_label=excluded.tertiary_label, folded_primary=excluded.folded_primary, folded_place=excluded.folded_place, utility_ids=excluded.utility_ids, rank_bonus=excluded.rank_bonus, seed_batch=excluded.seed_batch";

type RowValue = string | number | null;

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlLiteral(value: RowValue): string {
  if (value === null) return "NULL";
  return typeof value === "number" ? String(value) : sqlString(value);
}

function rowValues(row: AreaCatalogRow, seedBatch: string): RowValue[] {
  return [
    row.pcode,
    row.level,
    row.labels.primary,
    row.labels.secondary ?? null,
    row.labels.tertiary ?? null,
    row.foldedPrimary,
    row.foldedPlace,
    JSON.stringify(row.utilityIds),
    row.rankBonus,
    seedBatch,
  ];
}

export function buildAreaCatalogSeedSql(
  rows: readonly AreaCatalogRow[],
  seedBatch: string = randomUUID(),
): string {
  if (rows.length === 0) {
    throw new Error("Area catalog is empty; refusing to emit seed SQL");
  }
  const statements: string[] = [];
  for (let index = 0; index < rows.length; index += ROWS_PER_INSERT) {
    const values = rows
      .slice(index, index + ROWS_PER_INSERT)
      .map(
        (row) =>
          `(${rowValues(row, seedBatch).map(sqlLiteral).join(", ")})`,
      )
      .join(",\n  ");
    statements.push(
      `INSERT INTO area_catalog (${INSERT_COLUMNS}) VALUES\n  ${values} ${UPSERT_CLAUSE};`,
    );
  }
  statements.push(
    `DELETE FROM area_catalog WHERE seed_batch != ${sqlString(seedBatch)};`,
  );
  return `${statements.join("\n")}\n`;
}

function insertStatements(
  rows: readonly AreaCatalogRow[],
  seedBatch: string,
): D1Statement[] {
  const statements: D1Statement[] = [];
  for (let index = 0; index < rows.length; index += ROWS_PER_INSERT) {
    const part = rows.slice(index, index + ROWS_PER_INSERT);
    const placeholders = part
      .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .join(", ");
    statements.push({
      sql: `INSERT INTO area_catalog (${INSERT_COLUMNS}) VALUES ${placeholders} ${UPSERT_CLAUSE}`,
      params: part.flatMap((row) => rowValues(row, seedBatch)),
    });
  }
  return statements;
}

async function pushRows(
  executor: D1Executor,
  rows: readonly AreaCatalogRow[],
  seedBatch: string,
): Promise<void> {
  const statements: D1Statement[] = [
    ...insertStatements(rows, seedBatch),
    {
      sql: "DELETE FROM area_catalog WHERE seed_batch != ?",
      params: [seedBatch],
    },
  ];
  for (let index = 0; index < statements.length; index += BATCH_STATEMENTS) {
    await executor.batch(statements.slice(index, index + BATCH_STATEMENTS));
  }
}

export function argValue(
  argv: readonly string[],
  name: string,
): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  return value;
}

export function validateGazetteer(raw: unknown): PsgcGazetteer {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Gazetteer must be a JSON object");
  }
  const barangays = (raw as { barangays?: unknown }).barangays;
  if (!Array.isArray(barangays) || barangays.length === 0) {
    throw new Error("Gazetteer must have a non-empty barangays array");
  }
  return raw as PsgcGazetteer;
}

async function loadGazetteer(
  source: { dir: string } | { baseUrl: string },
): Promise<PsgcGazetteer> {
  if ("dir" in source) {
    const raw = await readFile(
      path.join(source.dir, "beacon-psgc-gazetteer.json"),
      "utf8",
    );
    return validateGazetteer(JSON.parse(raw));
  }
  const url = `${source.baseUrl.replace(/\/+$/, "")}/beacon-psgc-gazetteer.json`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  }
  return validateGazetteer(await response.json());
}

export async function main(argv: readonly string[]): Promise<void> {
  const sourceDir = argValue(argv, "--source") ?? process.env.GEO_SOURCE_DIR;
  const baseUrl =
    argValue(argv, "--base-url") ??
    process.env.GEO_BUNDLE_BASE_URL ??
    DEFAULT_BASE_URL;
  const sqlOut = argValue(argv, "--sql-out");
  const remote = argv.includes("--remote");
  if (!sqlOut && !remote) {
    throw new Error("Provide --sql-out <file> or --remote");
  }
  const source = sourceDir ? { dir: sourceDir } : { baseUrl };
  const gazetteer = await loadGazetteer(source);
  const rows = buildAreaCatalogRows(gazetteer, listActiveUtilities());
  if (rows.length === 0) {
    throw new Error("Area catalog is empty; refusing to seed");
  }
  const seedBatch = randomUUID();

  if (sqlOut) {
    await writeFile(sqlOut, buildAreaCatalogSeedSql(rows, seedBatch), "utf8");
    console.log(`Wrote ${rows.length} area catalog rows to ${sqlOut}.`);
    console.log(
      `Apply it: wrangler d1 execute beacon-db --local --file=${sqlOut}`,
    );
  }

  if (remote) {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
    const apiToken = process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !databaseId || !apiToken) {
      throw new Error(
        "Set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID, and CLOUDFLARE_API_TOKEN for --remote",
      );
    }
    const executor = createHttpD1Executor({
      accountId,
      databaseId,
      apiToken,
    });
    await pushRows(executor, rows, seedBatch);
    console.log(`Pushed ${rows.length} area catalog rows to D1 ${databaseId}.`);
  }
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
