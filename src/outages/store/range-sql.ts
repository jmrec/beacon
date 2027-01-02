import type { TimeRange } from "./types.ts";

// Outages are stored with ends_at = MAX_SAFE_INTEGER while open, so "still
// going at `from`" is the same test as "ended at or after `from`".
const RECENT_MS = 180 * 86_400_000;

/**
 * SQL selecting `columns` of the advisories that overlap `range`, with the
 * params to bind. Same rows as `overlaps()` in rules.ts.
 *
 * Index choice matters on D1, where cost is rows read. `ends_at` is read
 * from `range.from` upwards, so for a recent range that is about the range
 * itself. Left to itself SQLite picks (utility_id, starts_at) for a scoped
 * query, which reads the utility's whole history up to `range.to`. For an
 * old range that is the smaller side, so it is left alone there.
 */
export function advisoryRangeSql(
  columns: string,
  range: TimeRange,
  utilityId: string | undefined,
  now = Date.now(),
): { sql: string; params: (string | number)[] } {
  const scope = utilityId === undefined ? "" : " AND utility_id = ?";
  const scoped = utilityId === undefined ? [] : [utilityId];
  const byEndsAt =
    utilityId !== undefined && now - range.from.getTime() <= RECENT_MS
      ? " INDEXED BY advisories_ends_at"
      : "";
  return {
    sql: `SELECT ${columns} FROM advisories WHERE starts_at IS NULL AND state = 'ongoing'${scope}
          UNION ALL
          SELECT ${columns} FROM advisories${byEndsAt} WHERE ends_at >= ? AND starts_at <= ?${scope}`,
    params: [...scoped, range.from.getTime(), range.to.getTime(), ...scoped],
  };
}

/** SQL for the saved placements of the advisories that overlap `range`. */
export function placementRangeSql(
  range: TimeRange,
  utilityId: string | undefined,
  now = Date.now(),
) {
  const inner = advisoryRangeSql("utility_id, kind, id", range, utilityId, now);
  return {
    // Drive from the advisories in range and look each placement up by key;
    // an IN (...) here makes SQLite scan the whole placements table.
    sql: `SELECT p.data FROM (${inner.sql}) AS a
          JOIN advisory_placements AS p
            ON p.utility_id = a.utility_id AND p.kind = a.kind AND p.id = a.id`,
    params: inner.params,
  };
}
