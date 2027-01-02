import { z } from "@hono/zod-openapi";
import { CAUSE_CATEGORIES } from "../outages/causes.ts";
import {
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_DAYS,
  HISTORY_MAX_LIMIT,
} from "./open-data/history.ts";
import { PLACES_MAX_LIMIT } from "./open-data/places.ts";

// Request and response shapes for /api/v1. They feed /openapi.json and the
// docs page. Handlers check input with the request schemas; responses are
// documentation only.

/** One vocabulary for /outages and /outages/history: the public status of an outage. */
export const STATES = [
  "ongoing",
  "scheduled",
  "completed",
  "cancelled",
  "restored",
  "unconfirmed",
] as const;

export const STATE_MEANINGS: Record<(typeof STATES)[number], string> = {
  ongoing:
    "Happening now, as far as the latest advisory says. A planned outage is ongoing inside its time window.",
  scheduled: "A planned outage that has not started yet.",
  completed: "A planned outage whose end time has passed.",
  cancelled: "A planned outage that the utility called off.",
  restored: "An unplanned outage that the utility has marked as over.",
  unconfirmed:
    "Beacon stopped getting updates before it could confirm how this outage ended. For an unplanned outage, no end time is given and downtime is counted only up to when updates stopped. For a planned one, the announced end time is kept.",
};

const stateDescription = (lead: string) =>
  `${lead}\n\n${STATES.map((state) => `- ${state}: ${STATE_MEANINGS[state]}`).join("\n")}`;

const stateMeta = (lead: string) => ({
  description: stateDescription(lead),
  "x-enumDescriptions": STATE_MEANINGS,
});

const d = (description: string, example?: unknown) =>
  example === undefined ? { description } : { description, example };

const isoPht = (description: string, example = "2026-12-28T08:30:00+08:00") =>
  z.string().openapi(d(description, example));

const pcode = z
  .string()
  .openapi(d("10-digit PSGC code (Q2_2024).", "1430300002"));

export const errorBody = z
  .object({
    error: z.object({
      code: z
        .string()
        .openapi(d("Stable machine-readable code.", "INVALID_WINDOW")),
      message: z
        .string()
        .openapi(
          d(
            "Short explanation for a person.",
            "window must be one of 7d, 30d, 90d",
          ),
        ),
    }),
  })
  .openapi("Error", {
    description: "Every error uses this body. Errors are never cached.",
  });

const meta = {
  version: z.literal("v1"),
  generatedAt: isoPht(
    "When this response was built (UTC).",
    "2026-12-28T01:00:00.000Z",
  ),
  psgcVersion: z.string().openapi(d("PSGC release used for codes.", "Q2_2024")),
  attribution: z
    .string()
    .openapi(
      d(
        "Credit line to keep when republishing.",
        "Beacon Open Data (unofficial; sourced from utility advisories)",
      ),
    ),
};

const pausedSince = z
  .string()
  .nullable()
  .openapi(
    d(
      "When Beacon stopped updating this utility, or null while it still does. After that moment nothing newer is known.",
      null,
    ),
  );

const envelope = <T extends z.ZodType, M extends z.ZodRawShape>(
  data: T,
  extraMeta: M = {} as M,
) => z.object({ meta: z.object({ ...meta, ...extraMeta }), data });

// ---------------------------------------------------------------- /utilities

export const utilitiesResponse = envelope(
  z.array(
    z.object({
      id: z
        .string()
        .openapi(d("Utility id used in `utility=` parameters.", "beneco")),
      name: z.string().openapi(d("Full name.", "Benguet Electric Cooperative")),
      shortName: z.string().openapi(d("Short name.", "BENECO")),
      sourceType: z
        .string()
        .openapi(d("Where Beacon gets its outages.", "beneco-adms")),
      municipalities: z
        .array(pcode)
        .openapi(d("Cities and municipalities served (PSGC).")),
      capabilities: z.object({
        feeders: z.boolean().openapi(d("Beacon maps feeders to barangays.")),
        unscheduled: z
          .boolean()
          .openapi(d("Unscheduled outages are reported.")),
      }),
      schedule: z
        .string()
        .openapi(
          d("Cron schedule Beacon used to poll this source.", "*/5 * * * *"),
        ),
      updatesPausedSince: pausedSince,
      historyAvailable: z
        .boolean()
        .openapi(
          d(
            "True when /outages/history, CSV and /analytics answer for this utility.",
            true,
          ),
        ),
      provenance: z
        .object({
          source: z.string(),
          verifiedAt: z.string(),
          notes: z.string().optional(),
        })
        .openapi(d("Where Beacon's utility details came from.")),
    }),
  ),
  { count: z.number().int().openapi(d("Number of utilities.", 133)) },
).openapi("UtilitiesResponse", {
  description: "Every utility Beacon covers.",
});

// ------------------------------------------------------------------ /outages

const scopeKind = z.enum(["whole", "partial", "included", "excluded"]);
const resolvedScope = z.object({
  kind: scopeKind.openapi(
    d(
      "whole: all of it. partial: part of it. included: only the listed barangays. excluded: all except the listed ones.",
    ),
  ),
  areas: z
    .array(z.string())
    .optional()
    .openapi(d("Smaller places (sitios, puroks) named inside it.")),
});

export const outagesResponse = envelope(
  z.object({
    utilityId: z.string().openapi(d("Utility asked for.", "beneco")),
    period: z.enum(["today", "this_week", "last_week"]),
    range: z.object({
      from: isoPht("Start (UTC).", "2026-12-28T00:00:00.000Z"),
      to: isoPht("End (UTC).", "2026-12-28T09:00:00.000Z"),
    }),
    feedStatus: z
      .object({
        unscheduled: z.number().int(),
        scheduled: z.number().int(),
      })
      .openapi(
        d("How many advisories the utility's feed listed for the period."),
      ),
    advisories: z.array(
      z.object({
        id: z.number().int(),
        kind: z.enum(["unscheduled", "scheduled"]),
        feeder: z
          .string()
          .openapi(d("Feeder (power line) named by the utility.", "FEEDER_03")),
        area: z
          .string()
          .openapi(
            d(
              "The utility's own wording of the affected area.",
              "Baguio City: Asin",
            ),
          ),
        status: z.object({
          kind: z.string(),
          state: z.enum(STATES).openapi(stateMeta("Status of the outage.")),
        }),
        consumers: z
          .number()
          .int()
          .nullable()
          .openapi(d("Households affected, when the utility says.")),
        purpose: z.string().openapi(d("Reason given.", "Repair")),
        startsAt: z.string().nullable(),
        endsAt: z.string().nullable(),
        restoredAheadAt: z
          .string()
          .optional()
          .openapi(
            d(
              "The feed marked it restored at this future time; shown as ongoing.",
            ),
          ),
      }),
    ),
    resolvedAreas: z.array(
      z.object({
        outageId: z.number().int(),
        kind: z.enum(["unscheduled", "scheduled"]),
        ongoing: z.boolean(),
        resolvedRecently: z.boolean(),
        unconfirmed: z
          .literal(true)
          .optional()
          .openapi(d("Updates stopped before the end was known.")),
        placedBy: z
          .enum(["rules", "ai", "feeder"])
          .openapi(
            d(
              "rules: read by Beacon's matcher. ai: a language model helped read the text. feeder: guessed from the feeder's barangays (approximate).",
            ),
          ),
        pcodes: z
          .array(pcode)
          .openapi(d("Barangays reached, expanded from whole cities.")),
        municipalities: z.array(
          z.object({
            pcode: pcode.optional(),
            name: z.string(),
            scope: resolvedScope,
            barangays: z.array(
              z.object({
                pcode: pcode.optional(),
                name: z.string(),
                scope: resolvedScope,
              }),
            ),
          }),
        ),
        unresolved: z
          .array(z.string())
          .openapi(
            d("Place names Beacon could not match. Kept, never hidden."),
          ),
      }),
    ),
    unresolvedCount: z
      .number()
      .int()
      .openapi(d("Total unresolved place names.")),
  }),
  {
    utilityId: z.string(),
    period: z.string(),
    updatesPausedSince: pausedSince,
  },
).openapi("OutagesResponse", {
  description:
    "Outages for a period, as the utility wrote them and as Beacon placed them on PSGC areas. A utility may post late or not at all: an empty list does not mean the power was on.",
});

export const outagesQuery = z.object({
  utility: z
    .string()
    .default("beneco")
    .openapi(d("Utility id from /utilities. Default beneco.", "beneco")),
  period: z
    .enum(["today", "this_week", "last_week"])
    .default("today")
    .openapi(d("Default today.", "this_week")),
});

// ------------------------------------------------------------------- /uptime

const bar = z.object({
  start: z.string(),
  end: z.string(),
  state: z.enum(["powered", "outage", "possible", "no_data"]),
  downtimeMs: z.number(),
});

const uptimeCommon = {
  utilityId: z.string(),
  window: z.enum(["7d", "30d", "90d"]),
  from: z.string(),
  to: z.string(),
  bucketMs: z.number().openapi(d("Length of each bar.", 86400000)),
  coverageStart: z
    .string()
    .nullable()
    .openapi(d("When Beacon began recording. Earlier time has no data.")),
  outageRecord: z
    .enum(["complete", "partial"])
    .openapi(
      d(
        "complete: the source logs every unscheduled outage, so silence means power was on. partial: it only relays some, so silence means nothing.",
      ),
    ),
};

export const uptimeResponse = envelope(
  z.union([
    z
      .object({
        ...uptimeCommon,
        feeders: z.array(
          z.object({
            feeder: z.string(),
            bars: z.array(bar),
            uptimePct: z.number().nullable(),
            downtimeMs: z.number(),
            outages: z.number().int(),
          }),
        ),
        planned: z.array(
          z.object({
            id: z.number().int(),
            feeder: z.string().nullable(),
            area: z.string(),
            consumers: z.number().nullable(),
            startsAt: z.string(),
            endsAt: z.string().nullable(),
          }),
        ),
        unmapped: z
          .array(
            z.object({
              kind: z.string(),
              id: z.number().int(),
              area: z.string(),
              startsAt: z.string().nullable(),
              endsAt: z.string().nullable(),
            }),
          )
          .openapi(d("Advisories that could not be tied to any feeder.")),
        unmappedCount: z.number().int(),
        barangayCount: z.number().int(),
      })
      .openapi("UptimeSummary", {
        description: "Without `pcode`: per-feeder uptime for the utility.",
      }),
    z
      .object({
        ...uptimeCommon,
        barangay: z.object({
          pcode,
          name: z.string(),
          municipality: z.string(),
          feeders: z.array(z.string()),
        }),
        bars: z.array(bar),
        uptimePct: z
          .number()
          .nullable()
          .openapi(
            d(
              "Share of observed time with power. Null when the source is partial.",
            ),
          ),
        downtimeMs: z.number(),
        outages: z.number().int(),
        possibleOutages: z
          .number()
          .int()
          .openapi(d("Notices that may have reached this barangay.")),
        notices: z.array(
          z.object({
            kind: z.string(),
            id: z.number().int(),
            feeder: z.string().nullable(),
            area: z.string(),
            startsAt: z.string().nullable(),
            endsAt: z.string().nullable(),
            unconfirmed: z.literal(true).optional(),
          }),
        ),
        planned: z.array(
          z.object({
            id: z.number().int(),
            feeder: z.string().nullable(),
            area: z.string(),
            consumers: z.number().nullable(),
            startsAt: z.string(),
            endsAt: z.string().nullable(),
          }),
        ),
      })
      .openapi("UptimeBarangay", {
        description: "With `pcode`: one barangay's uptime.",
      }),
  ]),
  {
    utilityId: z.string(),
    window: z.string(),
    mode: z.enum(["summary", "barangay"]),
    pcode: z.string().optional(),
    updatesPausedSince: pausedSince,
  },
).openapi("UptimeResponse", {
  description:
    "How reliable the power was over a window, from recorded outages. Read `outageRecord` before trusting a high number.",
});

export const uptimeQuery = z.object({
  utility: z
    .string()
    .default("beneco")
    .openapi(d("Utility id from /utilities. Default beneco.", "beneco")),
  window: z
    .enum(["7d", "30d", "90d"])
    .default("30d")
    .openapi(d("Default 30d.", "30d")),
  pcode: z
    .string()
    .optional()
    .openapi(
      d(
        "Barangay PSGC code for one barangay's report. Omit for the utility summary.",
        "1430300002",
      ),
    ),
});

// ----------------------------------------------------------- /outages/history

const date = (name: string) =>
  z
    .string({ error: `${name} must be a date written YYYY-MM-DD` })
    .regex(/^\d{4}-\d{2}-\d{2}$/, {
      error: `${name} must be a date written YYYY-MM-DD`,
    })
    .optional();

const int = (name: string, min: number, max: number) =>
  z.coerce
    .number({ error: `${name} must be a whole number from ${min} to ${max}` })
    .int({ error: `${name} must be a whole number from ${min} to ${max}` })
    .min(min, { error: `${name} must be a whole number from ${min} to ${max}` })
    .max(max, {
      error: `${name} must be a whole number from ${min} to ${max}`,
    });

export const historyQuery = z.object({
  utility: z
    .string()
    .default("beneco")
    .openapi(
      d(
        "Utility id. Only utilities with `historyAvailable: true` answer. Default beneco.",
        "beneco",
      ),
    ),
  from: date("from").openapi(
    d(
      `Earliest Philippine start date, included: outages are chosen by the day they started. Default: six days before \`to\`. At most ${HISTORY_MAX_DAYS} days between from and to.`,
      "2026-12-01",
    ),
  ),
  to: date("to").openapi(
    d(
      "Latest Philippine start date, included: an outage that started later is left out. Default: today.",
      "2026-12-28",
    ),
  ),
  kind: z
    .enum(["scheduled", "unscheduled"], {
      error: "kind must be scheduled or unscheduled",
    })
    .optional()
    .openapi(d("Only this kind.")),
  state: z
    .enum(STATES, { error: `state must be one of ${STATES.join(", ")}` })
    .optional()
    .openapi(
      stateMeta(
        "Only outages with this status. Same values as `status.state` in /outages. Withdrawn notices are never listed.",
      ),
    ),
  pcode: z
    .string()
    .optional()
    .openapi(
      d(
        "Only outages that reach this province, city or barangay. A whole-city outage reaches every barangay in it.",
        "1430300002",
      ),
    ),
  limit: int("limit", 1, HISTORY_MAX_LIMIT)
    .default(HISTORY_DEFAULT_LIMIT)
    .openapi(
      d(
        `Outages per page, default ${HISTORY_DEFAULT_LIMIT}, max ${HISTORY_MAX_LIMIT}. Ignored for CSV.`,
        50,
      ),
    ),
  cursor: z
    .string()
    .optional()
    .openapi(d("`nextCursor` from the previous page. Ignored for CSV.")),
  format: z
    .enum(["json", "csv"], { error: "format must be json or csv" })
    .default("json")
    .openapi(
      d(
        "json (default) or csv: one row per outage, the whole range, no paging.",
      ),
    ),
});

const area = z.object({
  pcode: pcode
    .nullable()
    .openapi(d("Null when the place was read but has no PSGC code.")),
  name: z.string().openapi(d("Place name.", "Asin")),
  level: z.enum(["city", "barangay"]),
  scope: z
    .enum(["whole", "partial", "all_except", "not_affected"])
    .openapi(
      d(
        "whole: all of it. partial: part of it. all_except: all of this city except the not_affected barangays listed with it. not_affected: a barangay spared inside an all_except city.",
      ),
    ),
});

export const historyResponse = envelope(
  z.object({
    range: z.object({
      from: z.string().openapi(d("First Philippine date.", "2026-12-01")),
      to: z.string().openapi(d("Last Philippine date.", "2026-12-28")),
    }),
    total: z
      .number()
      .int()
      .openapi(d("Outages matching all filters, across all pages.", 37)),
    outages: z.array(
      z.object({
        utilityId: z.string(),
        id: z
          .number()
          .int()
          .openapi(d("Utility's advisory number. Unique with `kind`.", 101)),
        kind: z.enum(["scheduled", "unscheduled"]),
        state: z
          .enum(STATES)
          .openapi(
            stateMeta(
              "Status of the outage. Same values as `status.state` in /outages.",
            ),
          ),
        startsAt: isoPht("Start, Philippine time."),
        endsAt: z
          .string()
          .nullable()
          .openapi(
            d(
              "End, or null while ongoing or for an unplanned `unconfirmed` outage. A planned one keeps its announced end time.",
              "2026-12-28T11:00:00+08:00",
            ),
          ),
        feeder: z.string().nullable(),
        area: z
          .string()
          .openapi(
            d("The utility's own wording.", "Baguio City: Asin, Irisan"),
          ),
        reason: z.string().openapi(d("Reason given.", "Repair")),
        consumers: z.number().int().nullable(),
        placedBy: z
          .enum(["rules", "ai", "feeder"])
          .openapi(
            d("How Beacon placed it: rules, ai, or feeder (approximate)."),
          ),
        areas: z.array(area).openapi(d("Places Beacon matched. May be empty.")),
        unresolved: z
          .array(z.string())
          .openapi(
            d(
              "Place names Beacon could not match. Such outages stay in the results.",
            ),
          ),
        atPlace: z
          .enum(["yes", "unclear"])
          .optional()
          .openapi(
            d(
              "Only with `pcode`. unclear: matched only through its feeder, which serves many areas, so it may not have reached the place.",
            ),
          ),
      }),
    ),
    nextCursor: z
      .string()
      .nullable()
      .openapi(
        d("Pass as `cursor` for the next page, or null on the last page."),
      ),
    coverageStart: z
      .string()
      .nullable()
      .openapi(
        d("When Beacon began recording. Outages before this may be missing."),
      ),
    outageRecord: z.enum(["complete", "partial"]),
    unplacedOutages: z
      .number()
      .int()
      .optional()
      .openapi(
        d(
          "Only with `pcode`: outages in range that could not be placed on any area, so the filter could not match them.",
        ),
      ),
    unclearOutages: z
      .number()
      .int()
      .optional()
      .openapi(d("Only with `pcode`: how many of `total` are `unclear`.")),
    unmatched: z
      .object({
        total: z.number().int(),
        outages: z.array(
          z.object({
            id: z.number().int(),
            kind: z.enum(["scheduled", "unscheduled"]),
            startsAt: isoPht("Start, Philippine time."),
            feeder: z.string().nullable(),
            area: z.string().openapi(d("The utility's own wording.")),
          }),
        ),
      })
      .optional()
      .openapi(
        d(
          "Only with `pcode`: outages in range that are not in `total` but may belong there, because their place could not be pinned down. Same city first, then newest, at most 20.",
        ),
      ),
  }),
  { utilityId: z.string(), updatesPausedSince: pausedSince },
).openapi("HistoryResponse", {
  description:
    "Past outages, newest first. The record can be late or incomplete, and no result does not mean the power was on.",
});

// ------------------------------------------------------------------- /places

export const placesQuery = z.object({
  q: z
    .string({ error: "q must be at least 2 characters" })
    .min(2, { error: "q must be at least 2 characters" })
    .max(80, { error: "q must be at most 80 characters" })
    .openapi(
      d(
        "Place name, at least 2 characters. Accents and case are ignored.",
        "asin",
      ),
    ),
  limit: int("limit", 1, PLACES_MAX_LIMIT)
    .default(10)
    .openapi(d(`Default 10, max ${PLACES_MAX_LIMIT}.`, 5)),
});

export const placesResponse = envelope(
  z.array(
    z.object({
      pcode,
      level: z.enum(["province", "city", "barangay"]),
      name: z.string().openapi(d("Place name.", "Asin")),
      within: z
        .array(z.string())
        .openapi(
          d("Larger areas it sits in, nearest first.", [
            "Baguio City",
            "Benguet",
          ]),
        ),
      utilityIds: z
        .array(z.string())
        .openapi(d("Utilities that serve it.", ["beneco"])),
    }),
  ),
  { count: z.number().int() },
).openapi("PlacesResponse", {
  description:
    "Place search: turn a name into a PSGC code to use as `pcode`. It holds no outage data.",
});

// ---------------------------------------------------------------- /analytics

const areaStat = z.object({
  pcode,
  outages: z.number().int(),
  unscheduled: z.number().int(),
  downtimeHours: z
    .number()
    .openapi(d("Overlapping notices are not double counted.")),
  consumersAffected: z.number().int(),
  partial: z
    .boolean()
    .openapi(d("True when no notice covered the whole area.")),
});

export const analyticsQuery = z.object({
  utility: z
    .string()
    .default("beneco")
    .openapi(
      d(
        "Utility id. Only utilities with `historyAvailable: true` answer. Default beneco.",
        "beneco",
      ),
    ),
  window: z
    .enum(["7d", "30d", "90d"], { error: "window must be one of 7d, 30d, 90d" })
    .default("30d")
    .openapi(
      d("The last N Philippine days, today included. Default 30d.", "30d"),
    ),
});

export const analyticsResponse = envelope(
  z.object({
    window: z.enum(["7d", "30d", "90d"]),
    from: z.string(),
    to: z.string(),
    totals: z.object({
      outages: z.number().int(),
      unscheduled: z.number().int(),
      scheduled: z.number().int(),
      cancelled: z.number().int(),
      downtimeHours: z.number(),
      customerOutageHours: z.number(),
      outagesWithConsumers: z.number().int(),
      medianUnscheduledHours: z.number().nullable(),
      p90UnscheduledHours: z.number().nullable(),
      ongoing: z.number().int(),
      unplaced: z
        .number()
        .int()
        .openapi(d("Outages that could not be placed on any area.")),
    }),
    barangays: z.array(areaStat).openapi(d("Most downtime first.")),
    municipalities: z.array(areaStat),
    daily: z.array(
      z.object({
        date: z.string().openapi(d("Philippine date.", "2026-12-28")),
        unscheduled: z.number().int(),
        scheduled: z.number().int(),
        downtimeHours: z.number(),
      }),
    ),
    hourOfDay: z
      .array(z.number().int())
      .openapi(
        d("24 counts of unscheduled outage starts, index = Philippine hour."),
      ),
    byCause: z.array(
      z.object({
        category: z
          .string()
          .openapi(
            d(
              `One of: ${CAUSE_CATEGORIES.map((c) => c.id).join(", ")}, or unsorted.`,
            ),
          ),
        label: z.string(),
        group: z.enum(["fault", "work", "unsorted"]),
        outages: z.number().int(),
        downtimeHours: z.number(),
        wordings: z.array(
          z.object({ text: z.string(), outages: z.number().int() }),
        ),
      }),
    ),
    byFeeder: z.array(
      z.object({
        feeder: z.string(),
        outages: z.number().int(),
        downtimeHours: z.number(),
      }),
    ),
    coverage: z
      .object({
        since: z.string().nullable().openapi(d("When recording began.")),
        partial: z
          .boolean()
          .openapi(
            d(
              "True when recording began inside the window: figures understate it.",
            ),
          ),
        gapCount: z
          .number()
          .int()
          .openapi(d("Times Beacon could not reach the source.")),
        gapHours: z.number(),
      })
      .openapi(d("Read this before trusting the totals.")),
  }),
  {
    utilityId: z.string(),
    window: z.string(),
    updatesPausedSince: pausedSince,
  },
).openapi("AnalyticsResponse", {
  description:
    "Totals, daily counts, causes and worst areas for a window. Each outage counts once, on the day it started. Coverage gaps mean the numbers can be too low.",
});
