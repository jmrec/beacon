import { DatabaseSync } from "node:sqlite";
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

const SCHEMA = `
CREATE TABLE IF NOT EXISTS advisories (
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  state TEXT NOT NULL,
  starts_at INTEGER,
  ends_at INTEGER,
  data TEXT NOT NULL,
  utility_id TEXT NOT NULL DEFAULT 'beneco',
  PRIMARY KEY (utility_id, kind, id)
);
CREATE INDEX IF NOT EXISTS advisories_utility_starts_at ON advisories (utility_id, starts_at);
CREATE INDEX IF NOT EXISTS advisories_ends_at ON advisories (ends_at);
CREATE INDEX IF NOT EXISTS advisories_state ON advisories (state);
CREATE TABLE IF NOT EXISTS pairs (
  feeder TEXT NOT NULL,
  barangay_id INTEGER NOT NULL,
  barangay TEXT NOT NULL,
  municipality TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gaps (
  at INTEGER NOT NULL,
  source TEXT NOT NULL,
  reason TEXT NOT NULL,
  utility_id TEXT NOT NULL DEFAULT 'beneco'
);
CREATE INDEX IF NOT EXISTS gaps_utility_at ON gaps (utility_id, at);
CREATE TABLE IF NOT EXISTS area_resolutions (
  key TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cause_categories (
  key TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  model TEXT NOT NULL,
  classified_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS advisory_placements (
  utility_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  id INTEGER NOT NULL,
  area_key TEXT NOT NULL,
  gazetteer_version TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (utility_id, kind, id)
);
`;

export class SqliteOutageStore implements OutageStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    try {
      this.db = new DatabaseSync(file);
    } catch (error) {
      throw new Error(`Cannot open SQLITE_FILE "${file}"`, { cause: error });
    }
    this.db.exec("PRAGMA journal_mode = WAL");
    this.migrate();
    this.db.exec(SCHEMA);
    this.migrateCoverageStart();
  }

  close(): void {
    this.db.close();
  }

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    const insert = this.db.prepare(
      `INSERT INTO advisories (utility_id, kind, id, state, starts_at, ends_at, data)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (utility_id, kind, id) DO UPDATE SET
         state = excluded.state,
         starts_at = excluded.starts_at,
         ends_at = excluded.ends_at,
         data = excluded.data`,
    );
    this.transaction(() => {
      for (const a of advisories) {
        // An advisory with no end stays open-ended while ongoing (same rule as rules.ts overlaps).
        const startsAt = a.startsAt?.getTime() ?? null;
        const endsAt =
          a.endsAt?.getTime() ??
          (isOpen(a) ? Number.MAX_SAFE_INTEGER : startsAt);
        const utilityId = a.utilityId ?? DEFAULT_UTILITY_ID;
        insert.run(
          utilityId,
          a.kind,
          a.id,
          a.state,
          startsAt,
          endsAt,
          encodeAdvisory(a),
        );
      }
    });
  }

  async listAdvisories(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Advisory[]> {
    const { sql, params } = advisoryRangeSql("data", range, utilityId);
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
    return rows.map((row) => decodeAdvisory(row.data));
  }

  async loadAdvisoriesByKeys(
    keys: readonly AdvisoryKey[],
  ): Promise<Advisory[]> {
    const select = this.db.prepare(
      "SELECT data FROM advisories WHERE utility_id = ? AND kind = ? AND id = ?",
    );
    const found: Advisory[] = [];
    for (const { utilityId, kind, id } of keys) {
      const row = select.get(utilityId, kind, id) as
        | { data: string }
        | undefined;
      if (row) found.push(decodeAdvisory(row.data));
    }
    return found;
  }

  async deleteAdvisories(keys: readonly AdvisoryKey[]): Promise<void> {
    if (keys.length === 0) return;
    const deleteAdvisory = this.db.prepare(
      "DELETE FROM advisories WHERE utility_id = ? AND kind = ? AND id = ?",
    );
    const deletePlacement = this.db.prepare(
      "DELETE FROM advisory_placements WHERE utility_id = ? AND kind = ? AND id = ?",
    );
    this.transaction(() => {
      for (const { utilityId, kind, id } of keys) {
        deleteAdvisory.run(utilityId, kind, id);
        deletePlacement.run(utilityId, kind, id);
      }
    });
  }

  async listOpenAdvisories(utilityId?: string): Promise<Advisory[]> {
    const rows = this.db
      .prepare(
        `SELECT data FROM advisories
         WHERE state = 'ongoing'${utilityId === undefined ? "" : " AND utility_id = ?"}`,
      )
      .all(...(utilityId === undefined ? [] : [utilityId])) as {
      data: string;
    }[];
    return rows.map((row) => decodeAdvisory(row.data));
  }

  async savePairs(set: PairSet): Promise<void> {
    const insert = this.db.prepare(
      "INSERT INTO pairs (feeder, barangay_id, barangay, municipality) VALUES (?, ?, ?, ?)",
    );
    this.transaction(() => {
      this.db.exec("DELETE FROM pairs");
      for (const p of set.pairs) {
        insert.run(p.feeder, p.barangayId, p.barangay, p.municipality);
      }
      this.setMeta("pairs_refreshed_at", set.refreshedAt.toISOString());
    });
  }

  async loadPairs(): Promise<PairSet | null> {
    const refreshed = this.getMeta("pairs_refreshed_at");
    if (!refreshed) return null;
    const pairs = this.db
      .prepare(
        "SELECT feeder, barangay_id AS barangayId, barangay, municipality FROM pairs ORDER BY rowid",
      )
      .all() as unknown as FeederBarangayPair[];
    return {
      pairs: pairs.map((p) => ({ ...p })),
      refreshedAt: new Date(refreshed),
    };
  }

  async extendCoverage(from: Date, utilityId?: string): Promise<void> {
    const key = `coverage_start:${utilityId ?? DEFAULT_UTILITY_ID}`;
    // One statement, so concurrent calls cannot move it later; ISO UTC strings compare in time order.
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value
         WHERE excluded.value < meta.value`,
      )
      .run(key, from.toISOString());
  }

  async loadCoverageStart(utilityId?: string): Promise<Date | null> {
    const id = utilityId ?? DEFAULT_UTILITY_ID;
    let value = this.getMeta(`coverage_start:${id}`);
    if (!value && id === DEFAULT_UTILITY_ID) {
      value = this.getMeta("coverage_start");
    }
    return value ? new Date(value) : null;
  }

  async loadCoverageStartAll(): Promise<Date | null> {
    const row = this.db
      .prepare(
        "SELECT MIN(value) AS value FROM meta WHERE key LIKE 'coverage_start%'",
      )
      .get() as { value: string | null } | undefined;
    const value = row?.value;
    return value ? new Date(value) : null;
  }

  async recordGap(gap: Gap): Promise<void> {
    this.db
      .prepare(
        "INSERT INTO gaps (at, source, reason, utility_id) VALUES (?, ?, ?, ?)",
      )
      .run(
        gap.at.getTime(),
        gap.source,
        gap.reason,
        gap.utilityId ?? DEFAULT_UTILITY_ID,
      );
  }

  async listGaps(range: TimeRange, utilityId?: string): Promise<Gap[]> {
    const filter = utilityId === undefined ? "" : " AND utility_id = ?";
    const params =
      utilityId === undefined
        ? [range.from.getTime(), range.to.getTime()]
        : [range.from.getTime(), range.to.getTime(), utilityId];
    const rows = this.db
      .prepare(
        `SELECT at, source, reason, utility_id AS utilityId
         FROM gaps WHERE at BETWEEN ? AND ?${filter} ORDER BY at, rowid`,
      )
      .all(...params) as {
      at: number;
      source: GapSource;
      reason: string;
      utilityId: string;
    }[];
    return rows.map((row) => ({
      ...row,
      at: new Date(row.at),
      utilityId: row.utilityId ?? DEFAULT_UTILITY_ID,
    }));
  }

  async saveResolution(saved: SavedResolution): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO area_resolutions (key, data) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET data = excluded.data`,
      )
      .run(saved.key, encodeResolution(saved));
  }

  async loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>> {
    const found = new Map<string, SavedResolution>();
    const select = this.db.prepare(
      "SELECT data FROM area_resolutions WHERE key = ?",
    );
    for (const key of keys) {
      const row = select.get(key) as { data: string } | undefined;
      if (row) found.set(key, decodeResolution(row.data));
    }
    return found;
  }

  async saveCauses(saved: readonly SavedCause[]): Promise<void> {
    const upsert = this.db.prepare(
      `INSERT INTO cause_categories (key, category, model, classified_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET
         category = excluded.category,
         model = excluded.model,
         classified_at = excluded.classified_at`,
    );
    this.transaction(() => {
      for (const c of saved) {
        upsert.run(c.key, c.category, c.model, c.classifiedAt.toISOString());
      }
    });
  }

  async loadCauses(): Promise<Map<string, SavedCause>> {
    const rows = this.db
      .prepare(
        "SELECT key, category, model, classified_at AS classifiedAt FROM cause_categories",
      )
      .all() as {
      key: string;
      category: string;
      model: string;
      classifiedAt: string;
    }[];
    return new Map(
      rows.map((r) => [
        r.key,
        { ...r, classifiedAt: new Date(r.classifiedAt) },
      ]),
    );
  }

  async savePlacements(placements: readonly SavedPlacement[]): Promise<void> {
    const upsert = this.db.prepare(
      `INSERT INTO advisory_placements
         (utility_id, kind, id, area_key, gazetteer_version, data, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (utility_id, kind, id) DO UPDATE SET
         area_key = excluded.area_key,
         gazetteer_version = excluded.gazetteer_version,
         data = excluded.data,
         updated_at = excluded.updated_at`,
    );
    this.transaction(() => {
      for (const placement of placements) {
        upsert.run(
          placement.utilityId,
          placement.kind,
          placement.id,
          placement.areaKey,
          placement.gazetteerVersion,
          encodePlacement(placement),
          placement.updatedAt.toISOString(),
        );
      }
    });
  }

  async loadPlacements(
    keys: readonly AdvisoryKey[],
  ): Promise<Map<string, SavedPlacement>> {
    const found = new Map<string, SavedPlacement>();
    const select = this.db.prepare(
      `SELECT data FROM advisory_placements
       WHERE utility_id = ? AND kind = ? AND id = ?`,
    );
    for (const { utilityId, kind, id } of keys) {
      const row = select.get(utilityId, kind, id) as
        | { data: string }
        | undefined;
      if (row) {
        found.set(placementKey(utilityId, kind, id), decodePlacement(row.data));
      }
    }
    return found;
  }

  async listPlacements(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Map<string, SavedPlacement>> {
    const { sql, params } = placementRangeSql(range, utilityId);
    const rows = this.db.prepare(sql).all(...params) as { data: string }[];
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

  private tableColumns(table: string): string[] {
    const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
    }[];
    return rows.map((row) => row.name);
  }

  private migrate(): void {
    const advisoryColumns = this.tableColumns("advisories");
    const gapColumns = this.tableColumns("gaps");
    const migrateAdvisories =
      advisoryColumns.length > 0 && !advisoryColumns.includes("utility_id");
    const migrateGaps =
      gapColumns.length > 0 && !gapColumns.includes("utility_id");
    if (!migrateAdvisories && !migrateGaps) return;
    this.transaction(() => {
      if (migrateAdvisories) {
        this.db.exec(`
          CREATE TABLE advisories_new (
            kind TEXT NOT NULL,
            id INTEGER NOT NULL,
            state TEXT NOT NULL,
            starts_at INTEGER,
            ends_at INTEGER,
            data TEXT NOT NULL,
            utility_id TEXT NOT NULL DEFAULT 'beneco',
            PRIMARY KEY (utility_id, kind, id)
          );
          INSERT INTO advisories_new (utility_id, kind, id, state, starts_at, ends_at, data)
            SELECT 'beneco', kind, id, state, starts_at, ends_at, data FROM advisories;
          DROP TABLE advisories;
          ALTER TABLE advisories_new RENAME TO advisories;
          CREATE INDEX IF NOT EXISTS advisories_utility_starts_at ON advisories (utility_id, starts_at);
          CREATE INDEX IF NOT EXISTS advisories_ends_at ON advisories (ends_at);
          CREATE INDEX IF NOT EXISTS advisories_state ON advisories (state);
        `);
      }
      if (migrateGaps) {
        this.db.exec(`
          ALTER TABLE gaps ADD COLUMN utility_id TEXT NOT NULL DEFAULT 'beneco';
          CREATE INDEX IF NOT EXISTS gaps_utility_at ON gaps (utility_id, at);
        `);
      }
    });
  }

  private migrateCoverageStart(): void {
    const legacy = this.getMeta("coverage_start");
    if (legacy === null) return;
    const key = `coverage_start:${DEFAULT_UTILITY_ID}`;
    const existing = this.getMeta(key);
    if (existing === null || legacy < existing) this.setMeta(key, legacy);
    this.db.prepare("DELETE FROM meta WHERE key = 'coverage_start'").run();
  }

  private getMeta(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  private transaction(work: () => void): void {
    this.db.exec("BEGIN");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
