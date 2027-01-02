import type { AreaOverlayOutage } from "../../components/area-overlay.ts";
import {
  areaLevelOfPsgc,
  isPsgc,
  normalizeLegacyPcode,
  pcodeAtLevel,
} from "../../lib/psgc.ts";
import { SystemClock } from "../../outages/adms/clock.ts";
import type { Clock } from "../../outages/adms/types.ts";
import { knownEnd } from "../../outages/advisory/downtime.ts";
import { linkTwins, TWIN_TOLERANCE_MS } from "../../outages/advisory/link.ts";
import type { Advisory } from "../../outages/advisory/types.ts";
import { ReferenceCache } from "../../outages/areas/reach.ts";
import { toOutage } from "../../outages/feed-service.ts";
import {
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
} from "../../outages/geo-bundle.ts";
import {
  getPhtDateString,
  isValidDateString,
  rangeSpan,
} from "../../outages/outage-range.ts";
import type { StatusKey } from "../../outages/outage-status.ts";
import { toIso } from "../../outages/outage-time.ts";
import { placeAdvisories } from "../../outages/placement.ts";
import type { OutageStore, SavedPlacement } from "../../outages/store/types.ts";
import { type OutageRecord, outageRecordOf } from "../../outages/utilities.ts";
import { requireHistory } from "./access.ts";
import { toCsv } from "./csv.ts";
import { ApiError } from "./errors.ts";

export const HISTORY_MAX_DAYS = 90;
export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 200;
const DEFAULT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface HistoryInput {
  utilityId: string;
  /** PHT date, YYYY-MM-DD. Default: six days before `to`. */
  from?: string;
  /** PHT date, YYYY-MM-DD, included. Default: today. */
  to?: string;
  kind?: Advisory["kind"];
  /** The public status, the same words as `status.state` in /outages. */
  state?: StatusKey;
  /** Province, city or barangay PSGC code. */
  pcode?: string;
  /** Default 50, max 200. `"all"` returns every outage in the range (CSV). */
  limit?: number | "all";
  cursor?: string;
}

export interface HistoryArea {
  /** Null when the place was read but has no PSGC code. */
  pcode: string | null;
  name: string;
  level: "city" | "barangay";
  /**
   * whole: all of it. partial: part of it. all_except: all of this city
   * except the `not_affected` areas listed next to it. not_affected: a
   * barangay left out of an `all_except` city.
   */
  scope: "whole" | "partial" | "all_except" | "not_affected";
}

export interface HistoryOutage {
  utilityId: string;
  id: number;
  kind: Advisory["kind"];
  state: StatusKey;
  /** ISO 8601 with +08:00. */
  startsAt: string;
  /** Null while ongoing, or for an unplanned `unconfirmed` outage; a planned one keeps its announced end. */
  endsAt: string | null;
  feeder: string | null;
  /** The utility's own wording. */
  area: string;
  reason: string;
  consumers: number | null;
  placedBy: AreaOverlayOutage["placedBy"];
  areas: HistoryArea[];
  /** Places in the wording that Beacon could not match to a PSGC area. */
  unresolved: string[];
}

export interface HistoryPage {
  range: { from: string; to: string };
  total: number;
  outages: HistoryOutage[];
  nextCursor: string | null;
  coverageStart: string | null;
  outageRecord: OutageRecord;
  /** Only with `pcode`: outages in range that could not be placed on any area, so no place filter can match them. */
  unplacedOutages?: number;
}

export interface HistoryDeps {
  /** The read-only store from composition.ts, which knows which sources are paused. */
  store: OutageStore;
  clock?: Clock;
}

const references = new ReferenceCache();

function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

function addDays(date: string, days: number): string {
  return new Date((dayNumber(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

function resolveRange(input: HistoryInput, now: Date) {
  for (const [name, value] of [
    ["from", input.from],
    ["to", input.to],
  ] as const) {
    if (value !== undefined && !isValidDateString(value)) {
      throw new ApiError(
        400,
        "INVALID_DATE",
        `${name} must be a real date written YYYY-MM-DD`,
      );
    }
  }
  const to = input.to ?? getPhtDateString(now);
  const from = input.from ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (from > to) {
    throw new ApiError(400, "INVALID_RANGE", "from must not be after to");
  }
  if (dayNumber(to) - dayNumber(from) + 1 > HISTORY_MAX_DAYS) {
    throw new ApiError(
      400,
      "RANGE_TOO_LARGE",
      `a range covers at most ${HISTORY_MAX_DAYS} days`,
    );
  }
  return { from, to, span: rangeSpan({ from, to }) };
}

// Newest first; ties broken by kind then id so every outage has one place in the order.
type Position = { t: number; kind: Advisory["kind"]; id: number };

function isAfter(a: Position, cursor: Position): boolean {
  if (a.t !== cursor.t) return a.t < cursor.t;
  if (a.kind !== cursor.kind) return a.kind > cursor.kind;
  return a.id < cursor.id;
}

const positionOf = (a: Advisory): Position => ({
  t: (a.startsAt as Date).getTime(),
  kind: a.kind,
  id: a.id,
});

function encodeCursor(p: Position): string {
  return btoa(`${p.t}.${p.kind}.${p.id}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeCursor(cursor: string): Position {
  const bad = new ApiError(
    400,
    "INVALID_CURSOR",
    "cursor is not one this API returned",
  );
  try {
    const text = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
    const match = /^(\d{1,15})\.(scheduled|unscheduled)\.(\d{1,15})$/.exec(
      text,
    );
    if (!match) throw bad;
    return {
      t: Number(match[1]),
      kind: match[2] as Advisory["kind"],
      id: Number(match[3]),
    };
  } catch {
    throw bad;
  }
}

export function areasOf(outage: AreaOverlayOutage): HistoryArea[] {
  const areas: HistoryArea[] = [];
  for (const municipality of outage.municipalities) {
    const city = municipality.pcode ?? null;
    const scope = municipality.scope;
    if (scope.kind === "whole" || scope.kind === "partial") {
      areas.push({
        pcode: city,
        name: municipality.name,
        level: "city",
        scope: scope.kind,
      });
    } else if (scope.kind === "excluded") {
      areas.push({
        pcode: city,
        name: municipality.name,
        level: "city",
        scope: "all_except",
      });
      for (const b of scope.barangays) {
        areas.push({
          pcode: b.pcode ?? null,
          name: b.name,
          level: "barangay",
          scope: "not_affected",
        });
      }
    } else if (scope.kind === "included") {
      for (const b of scope.barangays) {
        areas.push({
          pcode: b.pcode ?? null,
          name: b.name,
          level: "barangay",
          scope: b.scope.kind === "whole" ? "whole" : "partial",
        });
      }
    }
  }
  return areas;
}

/**
 * True when the outage reaches this place. A whole city (or a city "all
 * except" some barangays) reaches every barangay inside it. A city that is
 * only partly affected with no barangay named matches the city and province
 * but not a single barangay, because nobody knows which.
 */
export function reaches(areas: readonly HistoryArea[], pcode: string): boolean {
  const level = areaLevelOfPsgc(pcode);
  const affected = areas.filter((a) => a.pcode && a.scope !== "not_affected");
  if (level === "province") {
    return affected.some(
      (a) => pcodeAtLevel(a.pcode ?? "", "province") === pcode,
    );
  }
  if (level === "city") {
    return affected.some((a) => pcodeAtLevel(a.pcode ?? "", "city") === pcode);
  }
  if (affected.some((a) => a.level === "barangay" && a.pcode === pcode))
    return true;
  const city = pcodeAtLevel(pcode, "city");
  const spared = areas.some(
    (a) => a.scope === "not_affected" && a.pcode === pcode,
  );
  return (
    !spared &&
    affected.some(
      (a) =>
        a.level === "city" &&
        a.pcode === city &&
        (a.scope === "whole" || a.scope === "all_except"),
    )
  );
}

async function place(
  store: OutageStore,
  utilityId: string,
  advisories: readonly Advisory[],
  preloaded?: Map<string, SavedPlacement>,
): Promise<AreaOverlayOutage[]> {
  if (advisories.length === 0) return [];
  const pairSet = await store.loadPairs();
  if (!isFullGeoBundleLoaded()) await loadUtilityGeoSlice(utilityId);
  const reference = references.get(pairSet, utilityId);
  const flags = { ongoing: false, resolvedRecently: false };
  return placeAdvisories(
    store,
    reference,
    reference.mappedFeeders.size === 0 ? [] : (pairSet?.pairs ?? []),
    advisories.map((advisory) => ({ advisory, flags })),
    preloaded,
  );
}

function present(
  advisory: Advisory,
  state: StatusKey,
  placed: AreaOverlayOutage,
  utilityId: string,
): HistoryOutage {
  const endsAt = knownEnd(advisory);
  return {
    utilityId,
    id: advisory.id,
    kind: advisory.kind,
    state,
    startsAt: toIso(advisory.startsAt as Date),
    endsAt: endsAt && toIso(endsAt),
    feeder: advisory.feeder,
    area: advisory.area,
    reason: advisory.reason,
    consumers: advisory.consumers,
    placedBy: placed.placedBy,
    areas: areasOf(placed),
    unresolved: [...placed.unresolved],
  };
}

export async function getHistory(
  input: HistoryInput,
  deps: HistoryDeps,
): Promise<HistoryPage> {
  requireHistory(input.utilityId);
  const now = (deps.clock ?? new SystemClock()).now();
  const { from, to, span } = resolveRange(input, now);
  let pcode: string | undefined;
  if (input.pcode !== undefined) {
    pcode = normalizeLegacyPcode(input.pcode);
    if (!pcode || !isPsgc(pcode)) {
      throw new ApiError(
        400,
        "INVALID_PCODE",
        "pcode must be a valid 10-digit PSGC",
      );
    }
  }
  const limit = input.limit ?? HISTORY_DEFAULT_LIMIT;
  const cursor =
    input.cursor === undefined ? undefined : decodeCursor(input.cursor);

  const { store } = deps;
  // A twin can start or end just outside the range, so read a little wider.
  const twinSpan = {
    from: new Date(span.from.getTime() - TWIN_TOLERANCE_MS),
    to: new Date(span.to.getTime() + TWIN_TOLERANCE_MS),
  };
  const [listed, coverageStart] = await Promise.all([
    store.listAdvisories(twinSpan, input.utilityId),
    store.loadCoverageStart(input.utilityId),
  ]);
  // Outages without a start time have no place in a newest-first order, so they
  // are left out. So are withdrawn notices, as in /outages (toOutage gives null).
  const stateOf = new Map<Advisory, StatusKey>();
  // Twins are linked before filtering, as in /outages and analytics.
  const matching = linkTwins(listed, now)
    .filter((a) => {
      const state = toOutage(a, now)?.status.state;
      if (!state) return false;
      stateOf.set(a, state);
      return (
        a.startsAt !== null &&
        a.startsAt >= span.from &&
        a.startsAt <= span.to &&
        (input.kind === undefined || a.kind === input.kind) &&
        (input.state === undefined || state === input.state)
      );
    })
    .sort((a, b) => {
      const pa = positionOf(a);
      const pb = positionOf(b);
      return isAfter(pa, pb) ? 1 : isAfter(pb, pa) ? -1 : 0;
    });

  // A place filter needs every outage placed; without one only the page is.
  let candidates = matching;
  let placedAll: AreaOverlayOutage[] | undefined;
  let unplaced: number | undefined;
  if (pcode) {
    // One read for every saved placement in the range, not one per 30 outages.
    placedAll = await place(
      store,
      input.utilityId,
      matching,
      await store.listPlacements(span, input.utilityId),
    );
    unplaced = placedAll.filter((p) => areasOf(p).length === 0).length;
    const keep = placedAll.map((p) => reaches(areasOf(p), pcode as string));
    candidates = matching.filter((_, i) => keep[i]);
    placedAll = placedAll.filter((_, i) => keep[i]);
  }

  const startIndex = cursor
    ? candidates.findIndex((a) => isAfter(positionOf(a), cursor))
    : 0;
  const end = limit === "all" ? candidates.length : startIndex + limit;
  const page = startIndex < 0 ? [] : candidates.slice(startIndex, end);
  const placedPage = placedAll
    ? placedAll.slice(startIndex, startIndex + page.length)
    : await place(
        store,
        input.utilityId,
        page,
        limit === "all"
          ? await store.listPlacements(span, input.utilityId)
          : undefined,
      );
  const more = startIndex >= 0 && end < candidates.length;

  return {
    range: { from, to },
    total: candidates.length,
    outages: page.map((a, i) =>
      present(a, stateOf.get(a) as StatusKey, placedPage[i], input.utilityId),
    ),
    nextCursor:
      more && page.length > 0
        ? encodeCursor(positionOf(page[page.length - 1]))
        : null,
    coverageStart: coverageStart ? toIso(coverageStart) : null,
    outageRecord: outageRecordOf(input.utilityId),
    ...(unplaced !== undefined ? { unplacedOutages: unplaced } : {}),
  };
}

export const HISTORY_CSV_HEADER = [
  "utilityId",
  "id",
  "kind",
  "state",
  "startsAt",
  "endsAt",
  "feeder",
  "area",
  "reason",
  "consumers",
  "placedBy",
  "areaPcodes",
  "areaNames",
  "areaScopes",
  "unresolved",
] as const;

/** One row per outage. The area columns are parallel lists joined with ";". */
export function historyCsv(outages: readonly HistoryOutage[]): string {
  return toCsv(
    HISTORY_CSV_HEADER,
    outages.map((o) => [
      o.utilityId,
      o.id,
      o.kind,
      o.state,
      o.startsAt,
      o.endsAt,
      o.feeder,
      o.area,
      o.reason,
      o.consumers,
      o.placedBy,
      o.areas.map((a) => a.pcode ?? "").join(";"),
      o.areas.map((a) => a.name).join(";"),
      o.areas.map((a) => a.scope).join(";"),
      o.unresolved.join(";"),
    ]),
  );
}
