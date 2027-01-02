import { type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  analyticsQuery,
  analyticsResponse,
  errorBody,
  historyQuery,
  historyResponse,
  outagesQuery,
  outagesResponse,
  placesQuery,
  placesResponse,
  STATES,
  uptimeQuery,
  uptimeResponse,
  utilitiesResponse,
} from "./open-data-schemas.ts";

const json = (schema: z.ZodType, example?: unknown) => ({
  "application/json": { schema, ...(example ? { example } : {}) },
});

// `message` is the exact text the API sends, so the example matches a real response.
const fail = (description: string, code: string, message: string) => ({
  description,
  content: json(errorBody, { error: { code, message } }),
});

/** A 400 that lists every code it can return, in the text and as an enum. */
const badRequest = (
  codes: Record<string, string>,
  example: { code: string; message: string },
) => ({
  description: `The request was refused. The error code says why:\n\n${Object.entries(
    codes,
  )
    .map(([code, meaning]) => `- ${code}: ${meaning}`)
    .join("\n")}`,
  content: json(
    z.object({
      error: z.object({
        code: z.enum(Object.keys(codes) as [string, ...string[]]),
        message: z.string(),
      }),
    }),
    { error: example },
  ),
});

const INVALID_UTILITY = "utility is not an active utility id.";

const common = {
  429: fail(
    "Too many requests from one address: wait for `Retry-After` seconds.",
    "RATE_LIMITED",
    "too many requests; slow down and retry after the time in Retry-After",
  ),
  500: fail("Internal server error", "INTERNAL_ERROR", "Internal server error"),
};

const NO_HISTORY = (name: string) =>
  `Beacon shares outage history, CSV and analytics only for BENECO for now. Recent outages (/outages) and uptime (/uptime) are still available for ${name}.`;

const meta = {
  version: "v1",
  generatedAt: "2026-12-28T01:00:00.000Z",
  psgcVersion: "Q2_2024",
  attribution: "Beacon Open Data (unofficial; sourced from utility advisories)",
};

const asin = {
  pcode: "1430300002",
  name: "Asin",
  level: "barangay",
  scope: "whole",
};

export const API_DESCRIPTION = [
  "Beacon's read-only, unofficial Open Data API for Philippine power outages. No key is needed; requests are limited per address.",
  "Outages come from utility advisories and can be late, wrong or missing: no result does not mean the power was on. Never use it for emergencies.",
  "Beacon shares outage history, CSV and analytics only for BENECO for now, so those endpoints answer 403 HISTORY_NOT_AVAILABLE for other utilities. Recent outages (/outages) and uptime (/uptime) are still available for them.",
  "Times are Philippine time (+08:00) unless a field says UTC. Place codes are 10-digit PSGC (Q2_2024).",
].join("\n\n");

export function registerDocs(registry: OpenAPIHono["openAPIRegistry"]) {
  registry.registerPath({
    method: "get",
    path: "/utilities",
    tags: ["Utilities"],
    summary: "List utilities",
    description:
      "Every utility Beacon covers, the places it serves, and whether its history is available. Cached for a day.",
    responses: {
      200: {
        description: "The utilities.",
        content: json(utilitiesResponse, {
          meta: { ...meta, count: 133 },
          data: [
            {
              id: "beneco",
              name: "Benguet Electric Cooperative",
              shortName: "BENECO",
              sourceType: "beneco-adms",
              municipalities: ["1401101000"],
              capabilities: { feeders: true, unscheduled: true },
              schedule: "*/5 * * * *",
              updatesPausedSince: null,
              historyAvailable: true,
              provenance: { source: "BENECO ADMS", verifiedAt: "2026-12-01" },
            },
          ],
        }),
      },
      429: common[429],
      500: common[500],
    },
  });

  registry.registerPath({
    method: "get",
    path: "/outages",
    tags: ["Outages"],
    summary: "Current and recent outages",
    description:
      "Outages for today, this week or last week, with the areas Beacon placed them on. For older outages use /outages/history.",
    request: { query: outagesQuery },
    responses: {
      200: {
        description: "Outages for the period.",
        content: json(outagesResponse, {
          meta: {
            ...meta,
            utilityId: "beneco",
            period: "today",
            updatesPausedSince: null,
          },
          data: {
            utilityId: "beneco",
            period: "today",
            range: {
              from: "2026-12-27T16:00:00.000Z",
              to: "2026-12-28T01:00:00.000Z",
            },
            feedStatus: { unscheduled: 1, scheduled: 0 },
            advisories: [
              {
                id: 101,
                kind: "unscheduled",
                feeder: "FEEDER_03",
                area: "Baguio City: Asin",
                status: { kind: "unscheduled", state: "ongoing" },
                consumers: null,
                purpose: "Repair",
                startsAt: "2026-12-28T08:00:00+08:00",
                endsAt: null,
              },
            ],
            resolvedAreas: [
              {
                outageId: 101,
                kind: "unscheduled",
                ongoing: true,
                resolvedRecently: false,
                placedBy: "rules",
                pcodes: ["1430300002"],
                municipalities: [
                  {
                    pcode: "1430300000",
                    name: "Baguio City",
                    scope: { kind: "included" },
                    barangays: [
                      {
                        pcode: "1430300002",
                        name: "Asin",
                        scope: { kind: "whole" },
                      },
                    ],
                  },
                ],
                unresolved: [],
              },
            ],
            unresolvedCount: 0,
          },
        }),
      },
      400: badRequest(
        {
          INVALID_UTILITY,
          INVALID_PERIOD: "period is not today, this_week or last_week.",
        },
        {
          code: "INVALID_PERIOD",
          message: "period must be one of today, this_week, last_week",
        },
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/uptime",
    tags: ["Outages"],
    summary: "Uptime",
    description:
      "How much of a window had power, for a utility's feeders or (with `pcode`) one barangay. Check `outageRecord` first: for utilities whose source is partial, silence means nothing.",
    request: { query: uptimeQuery },
    responses: {
      200: {
        description: "Uptime report.",
        content: json(uptimeResponse, {
          meta: {
            ...meta,
            utilityId: "beneco",
            window: "30d",
            mode: "barangay",
            pcode: "1430300002",
            updatesPausedSince: null,
          },
          data: {
            utilityId: "beneco",
            window: "30d",
            from: "2026-11-28T01:00:00.000Z",
            to: "2026-12-28T01:00:00.000Z",
            bucketMs: 86400000,
            coverageStart: "2026-10-01T00:00:00.000Z",
            outageRecord: "complete",
            barangay: {
              pcode: "1430300002",
              name: "Asin",
              municipality: "Baguio City",
              feeders: ["FEEDER_03"],
            },
            bars: [],
            uptimePct: 99.6,
            downtimeMs: 10800000,
            outages: 2,
            possibleOutages: 0,
            notices: [],
            planned: [],
          },
        }),
      },
      400: badRequest(
        {
          INVALID_UTILITY,
          INVALID_WINDOW: "window is not 7d, 30d or 90d.",
          INVALID_PCODE: "pcode is not a valid 10-digit PSGC code.",
        },
        {
          code: "INVALID_WINDOW",
          message: "window must be one of 7d, 30d, 90d",
        },
      ),
      404: fail(
        "No uptime for that barangay code in this utility.",
        "NOT_FOUND",
        "no uptime for pcode 1430300002 in utility beneco",
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/outages/history",
    tags: ["History"],
    summary: "Outage history (JSON or CSV)",
    description:
      "Past outages over up to 90 days, newest first, paged with `cursor`. `from` and `to` choose outages by their start date, so one that started before `from` is not listed even if it was still going. A planned outage and the matching unplanned report of it are listed once, as the planned outage, including when the two start on either side of `from` or `to`. Filter by kind, state or place. Outages Beacon could not place stay in the list with `unresolved` names, unless you filter by place. With `pcode`, `atPlace` marks matches made only through a feeder as `unclear`, and `unmatched` lists outages that may belong there but are not in `total`. Outages with no start time are left out. BENECO only. With `format=csv` you get one row per outage for the whole range; the area columns are parallel lists joined with `;`, and text that a spreadsheet could read as a formula starts with an apostrophe.",
    request: { query: historyQuery },
    responses: {
      200: {
        description: "A page of outages (JSON), or the whole range (CSV).",
        content: {
          ...json(historyResponse, {
            meta: { ...meta, utilityId: "beneco", updatesPausedSince: null },
            data: {
              range: { from: "2026-12-22", to: "2026-12-28" },
              total: 1,
              outages: [
                {
                  utilityId: "beneco",
                  id: 101,
                  kind: "unscheduled",
                  state: "restored",
                  startsAt: "2026-12-28T08:00:00+08:00",
                  endsAt: "2026-12-28T11:00:00+08:00",
                  feeder: "FEEDER_03",
                  area: "Baguio City: Asin",
                  reason: "Repair",
                  consumers: null,
                  placedBy: "rules",
                  areas: [asin],
                  unresolved: [],
                },
              ],
              nextCursor: null,
              coverageStart: "2026-10-01T08:00:00+08:00",
              outageRecord: "complete",
            },
          }),
          "text/csv": {
            schema: { type: "string" },
            example:
              "utilityId,id,kind,state,startsAt,endsAt,feeder,area,reason,consumers,placedBy,areaPcodes,areaNames,areaScopes,unresolved\r\nbeneco,101,unscheduled,restored,2026-12-28T08:00:00+08:00,2026-12-28T11:00:00+08:00,FEEDER_03,Baguio City: Asin,Repair,,rules,1430300002,Asin,whole,\r\n",
          },
        },
      },
      400: badRequest(
        {
          INVALID_UTILITY,
          INVALID_FROM: "from is not written YYYY-MM-DD.",
          INVALID_TO: "to is not written YYYY-MM-DD.",
          INVALID_DATE: "from or to is written right but is not a real date.",
          INVALID_RANGE: "from is after to.",
          RANGE_TOO_LARGE: "the days from `from` to `to` number more than 90.",
          INVALID_KIND: "kind is not scheduled or unscheduled.",
          INVALID_STATE: `state is not one of ${STATES.join(", ")}.`,
          INVALID_PCODE: "pcode is not a valid 10-digit PSGC code.",
          INVALID_LIMIT: "limit is not a whole number from 1 to 200.",
          INVALID_CURSOR: "cursor is not one this API returned.",
          INVALID_FORMAT: "format is not json or csv.",
        },
        {
          code: "RANGE_TOO_LARGE",
          message: "a range covers at most 90 days",
        },
      ),
      403: fail(
        "Beacon shares outage history, CSV and analytics only for BENECO for now.",
        "HISTORY_NOT_AVAILABLE",
        NO_HISTORY("ALECO"),
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/places",
    tags: ["Places"],
    summary: "Find a place code",
    description:
      "Search provinces, cities and barangays by name to get the PSGC code that other endpoints take as `pcode`. Covers places served by every utility; it holds no outage data.",
    request: { query: placesQuery },
    responses: {
      200: {
        description: "Matching places, best first.",
        content: json(placesResponse, {
          meta: { ...meta, count: 1 },
          data: [
            {
              pcode: "1430300002",
              level: "barangay",
              name: "Asin",
              within: ["Baguio City", "Benguet"],
              utilityIds: ["beneco"],
            },
          ],
        }),
      },
      400: badRequest(
        {
          INVALID_Q:
            "q is missing, shorter than 2 characters, or longer than 80.",
          INVALID_QUERY:
            "q is shorter than 2 characters once spaces are trimmed.",
          INVALID_LIMIT: "limit is not a whole number from 1 to 20.",
        },
        { code: "INVALID_Q", message: "q must be at least 2 characters" },
      ),
      ...common,
    },
  });

  registry.registerPath({
    method: "get",
    path: "/analytics",
    tags: ["History"],
    summary: "Outage analytics",
    description:
      "Totals, daily counts, causes and the worst-hit areas over the last 7, 30 or 90 Philippine days. Each outage counts once, on the day it started. Read `coverage` first: gaps and a late recording start make numbers too low. BENECO only.",
    request: { query: analyticsQuery },
    responses: {
      200: {
        description: "Analytics for the window.",
        content: json(analyticsResponse, {
          meta: {
            ...meta,
            utilityId: "beneco",
            window: "30d",
            updatesPausedSince: null,
          },
          data: {
            window: "30d",
            from: "2026-11-29T00:00:00+08:00",
            to: "2026-12-28T09:00:00+08:00",
            totals: {
              outages: 40,
              unscheduled: 31,
              scheduled: 9,
              cancelled: 1,
              downtimeHours: 120.5,
              customerOutageHours: 3400,
              outagesWithConsumers: 9,
              medianUnscheduledHours: 1.2,
              p90UnscheduledHours: 4.5,
              ongoing: 0,
              unplaced: 2,
            },
            barangays: [
              {
                pcode: "1430300002",
                outages: 5,
                unscheduled: 4,
                downtimeHours: 9.5,
                consumersAffected: 0,
                partial: false,
              },
            ],
            municipalities: [],
            daily: [
              {
                date: "2026-12-28",
                unscheduled: 1,
                scheduled: 0,
                downtimeHours: 3,
              },
            ],
            hourOfDay: Array.from({ length: 24 }, () => 0),
            byCause: [],
            byFeeder: [{ feeder: "FEEDER_03", outages: 5, downtimeHours: 9.5 }],
            coverage: {
              since: "2026-10-01T08:00:00+08:00",
              partial: false,
              gapCount: 0,
              gapHours: 0,
            },
          },
        }),
      },
      400: badRequest(
        {
          INVALID_UTILITY,
          INVALID_WINDOW: "window is not 7d, 30d or 90d.",
        },
        {
          code: "INVALID_WINDOW",
          message: "window must be one of 7d, 30d, 90d",
        },
      ),
      403: fail(
        "Beacon shares outage history, CSV and analytics only for BENECO for now.",
        "HISTORY_NOT_AVAILABLE",
        NO_HISTORY("ALECO"),
      ),
      ...common,
    },
  });
}
