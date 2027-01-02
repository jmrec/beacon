import { formatError } from "../../lib/errors.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import {
  decodeAdvisory,
  decodePlacement,
  decodeResolution,
  encodeAdvisory,
  encodePlacement,
  encodeResolution,
  placementKey,
} from "./codec.ts";
import { pairsEqual } from "./diff.ts";
import { advisoryRangeSql, placementRangeSql } from "./range-sql.ts";
import { isOpen } from "./rules.ts";
import type {
  AdvisoryKey,
  Gap,
  GapSource,
  OutageStore,
  PairSet,
  SavedCause,
  SavedPlacement,
  SavedResolution,
  TimeRange,
} from "./types.ts";

export interface D1Statement {
  sql: string;
  params?: readonly unknown[];
}

export interface D1Executor {
  query<T = Record<string, unknown>>(stmt: D1Statement): Promise<T[]>;
  batch(stmts: readonly D1Statement[]): Promise<void>;
}

interface D1PreparedStatementLike {
  bind(...params: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown>;
}

const MAX_BOUND_PARAMS = 90;
const MAX_BATCH_STATEMENTS = 50;
const MAX_IN_KEYS = 50;
const PAIR_ROWS_PER_INSERT = 20;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    parts.push(items.slice(index, index + size));
  }
  return parts;
}

function prepare(db: D1DatabaseLike, stmt: D1Statement) {
  const statement = db.prepare(stmt.sql);
  return stmt.params && stmt.params.length > 0
    ? statement.bind(...stmt.params)
    : statement;
}

export function createBindingD1Executor(db: D1DatabaseLike): D1Executor {
  return {
    async query<T>(stmt: D1Statement): Promise<T[]> {
      const result = await prepare(db, stmt).all<T>();
      return result.results ?? [];
    },
    async batch(stmts: readonly D1Statement[]): Promise<void> {
      if (stmts.length === 0) return;
      await db.batch(stmts.map((stmt) => prepare(db, stmt)));
    },
  };
}

interface D1HttpBody {
  success?: boolean;
  result?: unknown;
  errors?: { message?: string }[];
}

function isRetryableStatement(sql: string): boolean {
  const normalized = sql.trim().replace(/\s+/g, " ").toUpperCase();
  if (/^(SELECT|DELETE)\b/.test(normalized)) return true;
  if (!/^INSERT\b/.test(normalized)) return false;
  return (
    /\bON CONFLICT\b/.test(normalized) ||
    /^INSERT OR (IGNORE|REPLACE)\b/.test(normalized)
  );
}

function wait(ms: number): Promise<void> {
  return ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();
}

export function createHttpD1Executor(config: {
  accountId: string;
  databaseId: string;
  apiToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}): D1Executor {
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const timeoutMs = config.timeoutMs ?? 30_000;
  const maxRetries = config.maxRetries ?? 3;
  const retryDelayMs = config.retryDelayMs ?? 250;
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;

  async function execute(stmt: D1Statement): Promise<unknown[]> {
    const retryableSql = isRetryableStatement(stmt.sql);
    for (let attempt = 0; ; attempt += 1) {
      const retry = async () => {
        if (!retryableSql || attempt >= maxRetries) return false;
        await wait(retryDelayMs * 2 ** attempt);
        return true;
      };
      let response: Response;
      let text: string;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ sql: stmt.sql, params: stmt.params ?? [] }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await response.text();
      } catch (error) {
        if (await retry()) continue;
        throw new Error(`D1 HTTP fetch failed: ${formatError(error)}`, {
          cause: error,
        });
      }
      let body: D1HttpBody | null = null;
      try {
        body = JSON.parse(text) as D1HttpBody;
      } catch {
        body = null;
      }
      const detail = body?.errors
        ?.map((error) => error.message)
        .filter((message): message is string => Boolean(message))
        .join("; ");
      if (!response.ok) {
        const structuredErrors =
          Array.isArray(body?.errors) && body.errors.length > 0;
        const retryable =
          response.status === 429 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504 ||
          (response.status === 500 && !structuredErrors);
        if (retryable && (await retry())) continue;
        throw new Error(
          `D1 HTTP query failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : text ? `: ${text}` : ""}`,
        );
      }
      if (!body || body.success !== true) {
        throw new Error(
          `D1 HTTP query was not successful${detail ? `: ${detail}` : body ? ": success=false" : ": invalid JSON response"}`,
        );
      }
      if (!Array.isArray(body.result)) {
        throw new Error(
          "D1 HTTP query failed: response result is not an array",
        );
      }
      const first = body.result[0] as { results?: unknown } | null | undefined;
      const results = first?.results;
      if (first !== undefined && !Array.isArray(results)) {
        throw new Error(
          "D1 HTTP query failed: response result[0].results is not an array",
        );
      }
      return Array.isArray(results) ? results : [];
    }
  }

  return {
    async query<T>(stmt: D1Statement): Promise<T[]> {
      return (await execute(stmt)) as T[];
    },
    async batch(stmts: readonly D1Statement[]): Promise<void> {
      for (const stmt of stmts) await execute(stmt);
    },
  };
}

export class D1OutageStore implements OutageStore {
  private readonly d1: D1Executor;

  constructor(d1: D1Executor) {
    this.d1 = d1;
  }

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    await this.batch(
      advisories.map((a) => {
        const startsAt = a.startsAt?.getTime() ?? null;
        const endsAt =
          a.endsAt?.getTime() ??
          (isOpen(a) ? Number.MAX_SAFE_INTEGER : startsAt);
        return {
          sql: `INSERT INTO advisories (utility_id, kind, id, state, starts_at, ends_at, data)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (utility_id, kind, id) DO UPDATE SET
                  state = excluded.state,
                  starts_at = excluded.starts_at,
                  ends_at = excluded.ends_at,
                  data = excluded.data`,
          params: [
            a.utilityId ?? DEFAULT_UTILITY_ID,
            a.kind,
            a.id,
            a.state,
            startsAt,
            endsAt,
            encodeAdvisory(a),
          ],
        };
      }),
    );
  }

  async listAdvisories(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Advisory[]> {
    const { sql, params } = advisoryRangeSql("data", range, utilityId);
    const rows = await this.d1.query<{ data: string }>({ sql, params });
    return rows.map((row) => decodeAdvisory(row.data));
  }

  async loadAdvisoriesByKeys(
    keys: readonly AdvisoryKey[],
  ): Promise<Advisory[]> {
    const found: Advisory[] = [];
    const maxKeys = Math.min(MAX_IN_KEYS, Math.floor(MAX_BOUND_PARAMS / 3));
    for (const part of chunk(keys, maxKeys)) {
      const conditions = part
        .map(() => "(utility_id = ? AND kind = ? AND id = ?)")
        .join(" OR ");
      const params = part.flatMap(({ utilityId, kind, id }) => [
        utilityId,
        kind,
        id,
      ]);
      const rows = await this.d1.query<{ data: string }>({
        sql: `SELECT data FROM advisories WHERE ${conditions}`,
        params,
      });
      for (const row of rows) {
        found.push(decodeAdvisory(row.data));
      }
    }
    return found;
  }

  async deleteAdvisories(keys: readonly AdvisoryKey[]): Promise<void> {
    const statements: D1Statement[] = [];
    for (const { utilityId, kind, id } of keys) {
      statements.push(
        {
          sql: "DELETE FROM advisory_placements WHERE utility_id = ? AND kind = ? AND id = ?",
          params: [utilityId, kind, id],
        },
        {
          sql: "DELETE FROM advisories WHERE utility_id = ? AND kind = ? AND id = ?",
          params: [utilityId, kind, id],
        },
      );
    }
    await this.batch(statements);
  }

  async listOpenAdvisories(utilityId?: string): Promise<Advisory[]> {
    const rows = await this.d1.query<{ data: string }>({
      sql: `SELECT data FROM advisories
            WHERE state = 'ongoing'${utilityId === undefined ? "" : " AND utility_id = ?"}`,
      params: utilityId === undefined ? [] : [utilityId],
    });
    return rows.map((row) => decodeAdvisory(row.data));
  }

  async savePairs(set: PairSet): Promise<void> {
    const existing = await this.loadPairs();
    const unchanged =
      existing !== null && pairsEqual(existing.pairs, set.pairs);
    const statements: D1Statement[] = [];
    if (!unchanged) {
      statements.push({
        sql: "DELETE FROM meta WHERE key = ?",
        params: ["pairs_refreshed_at"],
      });
      statements.push({ sql: "DELETE FROM pairs" });
      for (const part of chunk(set.pairs, PAIR_ROWS_PER_INSERT)) {
        const rows = part.map(() => "(?, ?, ?, ?)").join(", ");
        statements.push({
          sql: `INSERT INTO pairs (feeder, barangay_id, barangay, municipality) VALUES ${rows}`,
          params: part.flatMap((pair) => [
            pair.feeder,
            pair.barangayId,
            pair.barangay,
            pair.municipality,
          ]),
        });
      }
    }
    statements.push({
      sql: `INSERT INTO meta (key, value) VALUES (?, ?)
            ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      params: ["pairs_refreshed_at", set.refreshedAt.toISOString()],
    });
    await this.batch(statements);
  }

  async loadPairs(): Promise<PairSet | null> {
    const refreshed = await this.getMeta("pairs_refreshed_at");
    if (!refreshed) return null;
    const pairs = await this.d1.query<FeederBarangayPair>({
      sql: "SELECT feeder, barangay_id AS barangayId, barangay, municipality FROM pairs ORDER BY rowid",
    });
    return {
      pairs: pairs.map((pair) => ({ ...pair })),
      refreshedAt: new Date(refreshed),
    };
  }

  async extendCoverage(from: Date, utilityId?: string): Promise<void> {
    const key = `coverage_start:${utilityId ?? DEFAULT_UTILITY_ID}`;
    await this.d1.batch([
      {
        sql: `INSERT INTO meta (key, value) VALUES (?, ?)
              ON CONFLICT (key) DO UPDATE SET value = excluded.value
              WHERE excluded.value < meta.value`,
        params: [key, from.toISOString()],
      },
    ]);
  }

  async loadCoverageStart(utilityId?: string): Promise<Date | null> {
    const id = utilityId ?? DEFAULT_UTILITY_ID;
    let value = await this.getMeta(`coverage_start:${id}`);
    if (!value && id === DEFAULT_UTILITY_ID) {
      value = await this.getMeta("coverage_start");
    }
    return value ? new Date(value) : null;
  }

  async loadCoverageStartAll(): Promise<Date | null> {
    const rows = await this.d1.query<{ value: string | null }>({
      sql: "SELECT MIN(value) AS value FROM meta WHERE key LIKE 'coverage_start%'",
    });
    const value = rows[0]?.value;
    return value ? new Date(value) : null;
  }

  async recordGap(gap: Gap): Promise<void> {
    await this.d1.batch([
      {
        sql: "INSERT INTO gaps (at, source, reason, utility_id) VALUES (?, ?, ?, ?)",
        params: [
          gap.at.getTime(),
          gap.source,
          gap.reason,
          gap.utilityId ?? DEFAULT_UTILITY_ID,
        ],
      },
    ]);
  }

  async listGaps(range: TimeRange, utilityId?: string): Promise<Gap[]> {
    const filter = utilityId === undefined ? "" : " AND utility_id = ?";
    const params =
      utilityId === undefined
        ? [range.from.getTime(), range.to.getTime()]
        : [range.from.getTime(), range.to.getTime(), utilityId];
    const rows = await this.d1.query<{
      at: number;
      source: GapSource;
      reason: string;
      utilityId: string;
    }>({
      sql: `SELECT at, source, reason, utility_id AS utilityId
            FROM gaps WHERE at BETWEEN ? AND ?${filter} ORDER BY at, rowid`,
      params,
    });
    return rows.map((row) => ({
      ...row,
      at: new Date(row.at),
      utilityId: row.utilityId ?? DEFAULT_UTILITY_ID,
    }));
  }

  async saveResolution(saved: SavedResolution): Promise<void> {
    await this.d1.batch([
      {
        sql: `INSERT INTO area_resolutions (key, data) VALUES (?, ?)
              ON CONFLICT (key) DO UPDATE SET data = excluded.data`,
        params: [saved.key, encodeResolution(saved)],
      },
    ]);
  }

  async loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>> {
    const found = new Map<string, SavedResolution>();
    for (const part of chunk(keys, MAX_IN_KEYS)) {
      const placeholders = part.map(() => "?").join(", ");
      const rows = await this.d1.query<{ data: string }>({
        sql: `SELECT data FROM area_resolutions WHERE key IN (${placeholders})`,
        params: part,
      });
      for (const row of rows) {
        const saved = decodeResolution(row.data);
        found.set(saved.key, saved);
      }
    }
    return found;
  }

  async saveCauses(saved: readonly SavedCause[]): Promise<void> {
    await this.batch(
      saved.map((cause) => ({
        sql: `INSERT INTO cause_categories (key, category, model, classified_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT (key) DO UPDATE SET
                category = excluded.category,
                model = excluded.model,
                classified_at = excluded.classified_at`,
        params: [
          cause.key,
          cause.category,
          cause.model,
          cause.classifiedAt.toISOString(),
        ],
      })),
    );
  }

  async loadCauses(): Promise<Map<string, SavedCause>> {
    const rows = await this.d1.query<{
      key: string;
      category: string;
      model: string;
      classifiedAt: string;
    }>({
      sql: "SELECT key, category, model, classified_at AS classifiedAt FROM cause_categories",
    });
    return new Map(
      rows.map((row) => [
        row.key,
        { ...row, classifiedAt: new Date(row.classifiedAt) },
      ]),
    );
  }

  async savePlacements(placements: readonly SavedPlacement[]): Promise<void> {
    await this.batch(
      placements.map((placement) => ({
        sql: `INSERT INTO advisory_placements
                (utility_id, kind, id, area_key, gazetteer_version, data, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT (utility_id, kind, id) DO UPDATE SET
                area_key = excluded.area_key,
                gazetteer_version = excluded.gazetteer_version,
                data = excluded.data,
                updated_at = excluded.updated_at`,
        params: [
          placement.utilityId,
          placement.kind,
          placement.id,
          placement.areaKey,
          placement.gazetteerVersion,
          encodePlacement(placement),
          placement.updatedAt.toISOString(),
        ],
      })),
    );
  }

  async loadPlacements(
    keys: readonly AdvisoryKey[],
  ): Promise<Map<string, SavedPlacement>> {
    const found = new Map<string, SavedPlacement>();
    const maxKeys = Math.min(MAX_IN_KEYS, Math.floor(MAX_BOUND_PARAMS / 3));
    for (const part of chunk(keys, maxKeys)) {
      const conditions = part
        .map(() => "(utility_id = ? AND kind = ? AND id = ?)")
        .join(" OR ");
      const params = part.flatMap(({ utilityId, kind, id }) => [
        utilityId,
        kind,
        id,
      ]);
      const rows = await this.d1.query<{ data: string }>({
        sql: `SELECT data FROM advisory_placements WHERE ${conditions}`,
        params,
      });
      for (const row of rows) {
        const placement = decodePlacement(row.data);
        found.set(
          placementKey(placement.utilityId, placement.kind, placement.id),
          placement,
        );
      }
    }
    return found;
  }

  async listPlacements(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Map<string, SavedPlacement>> {
    const { sql, params } = placementRangeSql(range, utilityId);
    const rows = await this.d1.query<{ data: string }>({ sql, params });
    const found = new Map<string, SavedPlacement>();
    for (const row of rows) {
      const placement = decodePlacement(row.data);
      found.set(
        placementKey(placement.utilityId, placement.kind, placement.id),
        placement,
      );
    }
    return found;
  }

  private async getMeta(key: string): Promise<string | null> {
    const rows = await this.d1.query<{ value: string }>({
      sql: "SELECT value FROM meta WHERE key = ?",
      params: [key],
    });
    return rows[0]?.value ?? null;
  }

  private async batch(statements: readonly D1Statement[]): Promise<void> {
    for (const part of chunk(statements, MAX_BATCH_STATEMENTS)) {
      await this.d1.batch(part);
    }
  }
}
