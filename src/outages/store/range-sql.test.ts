import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { fakeD1 } from "./fake-d1.ts";
import { advisoryRangeSql, placementRangeSql } from "./range-sql.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-29T04:00:00Z");
const OPEN = Number.MAX_SAFE_INTEGER;

// The query the stores used before range-sql.ts; results must not change.
const OLD_SQL = `SELECT data FROM advisories
  WHERE ((starts_at IS NULL AND state = 'ongoing')
     OR (starts_at <= ? AND ends_at >= ?))`;

function seeded(): DatabaseSync {
  const db = fakeD1().sqlite;
  const insert = db.prepare(
    `INSERT INTO advisories (utility_id, kind, id, state, starts_at, ends_at, data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let seed = 11;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let id = 1; id <= 1500; id++) {
    const utility = ["beneco", "aleco", "cenpelco"][id % 3];
    const kind = random() < 0.2 ? "scheduled" : "unscheduled";
    const start = NOW - random() * 400 * DAY;
    const roll = random();
    let state = "restored";
    let starts: number | null = start;
    let ends: number = start + (0.2 + random() * 8) * 3_600_000;
    if (roll < 0.03) {
      state = "ongoing"; // open: sentinel end
      ends = OPEN;
    } else if (roll < 0.06) {
      ends = start + (20 + random() * 60) * DAY; // began long before the range
    } else if (roll < 0.08) {
      state = "ongoing"; // no start time
      starts = null;
      ends = OPEN;
    } else if (roll < 0.1) {
      state = "cancelled";
      ends = start; // ends where it starts
    } else if (roll < 0.11) {
      starts = null; // no start, not ongoing: never matches
    }
    insert.run(utility, kind, id, state, starts, ends, `row-${id}`);
  }
  // Exact boundaries.
  insert.run(
    "beneco",
    "unscheduled",
    9001,
    "restored",
    NOW - 10 * DAY,
    NOW - 5 * DAY,
    "edge-end",
  );
  insert.run(
    "beneco",
    "unscheduled",
    9002,
    "restored",
    NOW - 2 * DAY,
    NOW - DAY,
    "edge-start",
  );
  return db;
}

const ranges = {
  today: { from: NOW - 4 * 3_600_000, to: NOW },
  "90 days": { from: NOW - 90 * DAY, to: NOW },
  "a year ago": { from: NOW - 350 * DAY, to: NOW - 320 * DAY },
  edges: { from: NOW - 5 * DAY, to: NOW - 2 * DAY },
  future: { from: NOW + DAY, to: NOW + 2 * DAY },
};

const rowsOf = (db: DatabaseSync, sql: string, params: (string | number)[]) =>
  (db.prepare(sql).all(...params) as { data: string }[])
    .map((r) => r.data)
    .sort();

describe("advisoryRangeSql", () => {
  const db = seeded();

  for (const [name, range] of Object.entries(ranges)) {
    for (const scope of [undefined, "beneco", "nobody"]) {
      it(`returns what the old query did: ${name}, ${scope ?? "all utilities"}`, () => {
        const u = scope === undefined ? "" : " AND utility_id = ?";
        const oldParams =
          scope === undefined
            ? [range.to, range.from]
            : [range.to, range.from, scope];
        const expected = rowsOf(db, OLD_SQL + u, oldParams);
        const { sql, params } = advisoryRangeSql(
          "data",
          { from: new Date(range.from), to: new Date(range.to) },
          scope,
          NOW,
        );
        expect(rowsOf(db, sql, params)).toEqual(expected);
        if (name === "90 days" && scope === "beneco") {
          expect(expected.length).toBeGreaterThan(30);
        }
      });
    }
  }

  const plan = (sql: string, params: (string | number)[]) =>
    (
      db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as {
        detail: string;
      }[]
    )
      .map((row) => row.detail)
      .join(" | ");

  it("reads a recent scoped range by ends_at, not the whole utility", () => {
    const range = { from: new Date(ranges["90 days"].from), to: new Date(NOW) };
    const { sql, params } = advisoryRangeSql("data", range, "beneco", NOW);
    expect(plan(sql, params)).toContain("advisories_ends_at (ends_at>?)");
    expect(plan(sql, params)).not.toMatch(/\(utility_id=\?\)/);
    // The old query walked every row of the utility.
    expect(plan(OLD_SQL + " AND utility_id = ?", [1, 1, "beneco"])).toContain(
      "advisories_utility_starts_at (utility_id=?)",
    );
  });

  it("leaves an old scoped range to the planner, which reads only up to its end", () => {
    const range = {
      from: new Date(ranges["a year ago"].from),
      to: new Date(ranges["a year ago"].to),
    };
    const { sql, params } = advisoryRangeSql("data", range, "beneco", NOW);
    expect(sql).not.toContain("INDEXED BY");
    expect(plan(sql, params)).toContain("starts_at<?");
  });

  it("uses ends_at for every unscoped range, as before", () => {
    const range = { from: new Date(ranges.today.from), to: new Date(NOW) };
    const { sql, params } = advisoryRangeSql("data", range, undefined, NOW);
    expect(plan(sql, params)).toContain("advisories_ends_at (ends_at>?)");
  });
});

describe("placementRangeSql", () => {
  it("looks placements up by key from the advisories in range, never scanning the table", () => {
    const db = fakeD1().sqlite;
    const range = { from: new Date(NOW - 90 * DAY), to: new Date(NOW) };
    for (const scope of ["beneco", undefined]) {
      const { sql, params } = placementRangeSql(range, scope, NOW);
      const plan = (
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as {
          detail: string;
        }[]
      )
        .map((row) => row.detail)
        .join(" | ");
      expect(plan).not.toMatch(/SCAN advisory_placements|SCAN p\b/);
      expect(plan).toContain(
        "SEARCH p USING INDEX sqlite_autoindex_advisory_placements_1",
      );
    }
  });
});
