import { DatabaseSync } from "node:sqlite";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import {
  decodeAdvisory,
  decodeResolution,
  encodeAdvisory,
  encodeResolution,
} from "./codec.ts";
import { isOpen } from "./rules.ts";
import type {
  Gap,
  GapSource,
  OutageStore,
  PairSet,
  SavedCause,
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
  PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS advisories_starts_at ON advisories (starts_at);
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
  reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gaps_at ON gaps (at);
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
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    const insert = this.db.prepare(
      `INSERT INTO advisories (kind, id, state, starts_at, ends_at, data)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, id) DO UPDATE SET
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
        insert.run(a.kind, a.id, a.state, startsAt, endsAt, encodeAdvisory(a));
      }
    });
  }

  async listAdvisories(range: TimeRange): Promise<Advisory[]> {
    const rows = this.db
      .prepare(
        `SELECT data FROM advisories
         WHERE (starts_at IS NULL AND state = 'ongoing')
            OR (starts_at <= ? AND ends_at >= ?)`,
      )
      .all(range.to.getTime(), range.from.getTime()) as { data: string }[];
    return rows.map((row) => decodeAdvisory(row.data));
  }

  async listOpenAdvisories(): Promise<Advisory[]> {
    const rows = this.db
      .prepare("SELECT data FROM advisories WHERE state = 'ongoing'")
      .all() as { data: string }[];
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

  async extendCoverage(from: Date): Promise<void> {
    // One statement, so concurrent calls cannot move it later; ISO UTC strings compare in time order.
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES ('coverage_start', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value
         WHERE excluded.value < meta.value`,
      )
      .run(from.toISOString());
  }

  async loadCoverageStart(): Promise<Date | null> {
    const value = this.getMeta("coverage_start");
    return value ? new Date(value) : null;
  }

  async recordGap(gap: Gap): Promise<void> {
    this.db
      .prepare("INSERT INTO gaps (at, source, reason) VALUES (?, ?, ?)")
      .run(gap.at.getTime(), gap.source, gap.reason);
  }

  async listGaps(range: TimeRange): Promise<Gap[]> {
    const rows = this.db
      .prepare(
        "SELECT at, source, reason FROM gaps WHERE at BETWEEN ? AND ? ORDER BY at, rowid",
      )
      .all(range.from.getTime(), range.to.getTime()) as {
      at: number;
      source: GapSource;
      reason: string;
    }[];
    return rows.map((row) => ({ ...row, at: new Date(row.at) }));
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
