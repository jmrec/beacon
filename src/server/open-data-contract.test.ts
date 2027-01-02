import { describe, expect, it, vi } from "vitest";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import type { OutageFeed } from "../outages/types.ts";
import type { BarangayUptime, UptimeReport } from "../outages/uptime.ts";
import { listActiveUtilities } from "../outages/utilities.ts";
import { createApi } from "./open-data-app.ts";

// Pins what /api/v1 callers (for example the PH Grid Dashboard) rely on today:
// addresses, JSON fields, headers, cache times and error bodies.

const JSON_TYPE = "application/json; charset=utf-8";
const SHORT_CACHE =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const LONG_CACHE = "public, max-age=3600, s-maxage=86400";

const feed: OutageFeed = {
  unscheduled: [
    {
      id: 1,
      kind: "unscheduled",
      feeder: "F1",
      area: "Baguio City: Asin",
      status: { kind: "unscheduled", state: "ongoing" },
      consumers: null,
      purpose: "Repair",
      startsAt: "2026-11-28T08:00:00+08:00",
      endsAt: null,
    },
  ],
  scheduled: [],
};

const overlay: AreaOverlayOutage[] = [
  {
    key: "unscheduled:1",
    kind: "unscheduled",
    outageId: 1,
    ongoing: true,
    resolvedRecently: false,
    placedBy: "rules",
    unresolved: ["Somewhere odd"],
    municipalities: [
      {
        id: 1,
        name: "Baguio City",
        pcode: "1430300000",
        confidence: "high",
        scope: { kind: "whole" },
      },
    ],
  },
];

const report: UptimeReport = {
  window: "30d",
  from: new Date("2026-10-29T01:00:00Z"),
  to: new Date("2026-11-28T01:00:00Z"),
  bucketMs: 86_400_000,
  coverageStart: new Date("2026-10-01T00:00:00Z"),
  outageRecord: "complete",
  feeders: [],
  pairs: [],
  unmapped: [],
  planned: [],
};

const barangayReport: BarangayUptime = {
  window: "30d",
  from: report.from,
  to: report.to,
  bucketMs: 86_400_000,
  coverageStart: report.coverageStart,
  outageRecord: "complete",
  barangay: {
    id: 236,
    name: "Bangao",
    benecoName: "Bangao",
    municipality: "Buguias",
    pcode: "1401105006",
    feeders: ["CIRCUIT_04"],
  },
  bars: [],
  uptimePct: 99.5,
  downtimeMs: 1000,
  outages: 1,
  possibleOutages: 0,
  notices: [],
  planned: [],
};

function makeApi(failing = false) {
  const boom = async () => {
    throw new Error("ENOENT /srv/secret/path");
  };
  return createApi({
    feed: { getFeed: failing ? boom : vi.fn(async () => feed) },
    overlay: { getOverlay: failing ? boom : vi.fn(async () => overlay) },
    uptime: {
      getUptime: failing ? boom : vi.fn(async () => report),
      getBarangayUptime: vi.fn(async (_w, pcode: string) =>
        pcode === "1401105006" ? barangayReport : null,
      ),
      listBarangays: vi.fn(async () => []),
    },
  });
}

const call = (path: string, method = "GET", failing = false) =>
  makeApi(failing).fetch(
    new Request(`http://localhost/api/v1${path}`, { method }),
  );

function expectCommon(response: Response) {
  expect(response.headers.get("Content-Type")).toBe(JSON_TYPE);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
    "GET, OPTIONS",
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
}

async function expectError(
  response: Response,
  status: number,
  code: string,
  message?: string,
) {
  expect(response.status).toBe(status);
  expectCommon(response);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const body = await response.json();
  expect(Object.keys(body)).toEqual(["error"]);
  expect(body.error.code).toBe(code);
  if (message) expect(body.error.message).toBe(message);
  else expect(typeof body.error.message).toBe("string");
}

const META = ["version", "generatedAt", "psgcVersion", "attribution"];

describe("/api/v1 contract", () => {
  it.each([
    "/utilities",
    "/outages",
    "/uptime",
  ])("OPTIONS %s answers 204 with CORS and no body", async (path) => {
    const response = await call(path, "OPTIONS");
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
      "GET, OPTIONS",
    );
    expect(response.headers.get("Access-Control-Max-Age")).toBe("86400");
    expect(await response.text()).toBe("");
  });

  it("GET /utilities: shape, headers and one-day cache", async () => {
    const response = await call("/utilities");
    expect(response.status).toBe(200);
    expectCommon(response);
    expect(response.headers.get("Cache-Control")).toBe(LONG_CACHE);
    const body = await response.json();
    expect(Object.keys(body)).toEqual(["meta", "data"]);
    expect(Object.keys(body.meta).sort()).toEqual([...META, "count"].sort());
    expect(body.meta.version).toBe("v1");
    expect(body.meta.psgcVersion).toBe("Q2_2024");
    expect(body.meta.count).toBe(listActiveUtilities().length);
    expect(Object.keys(body.data[0]).sort()).toEqual(
      [
        "id",
        "name",
        "shortName",
        "sourceType",
        "municipalities",
        "capabilities",
        "schedule",
        "updatesPausedSince",
        "provenance",
        "historyAvailable",
      ].sort(),
    );
    expect(
      body.data.find((u: { id: string }) => u.id === "beneco"),
    ).toMatchObject({ sourceType: "beneco-adms", updatesPausedSince: null });
  });

  it("GET /outages: shape, defaults and short cache", async () => {
    const response = await call("/outages");
    expect(response.status).toBe(200);
    expectCommon(response);
    expect(response.headers.get("Cache-Control")).toBe(SHORT_CACHE);
    const body = await response.json();
    expect(Object.keys(body.meta).sort()).toEqual(
      [...META, "utilityId", "period", "updatesPausedSince"].sort(),
    );
    expect(body.meta).toMatchObject({ utilityId: "beneco", period: "today" });
    expect(Object.keys(body.data).sort()).toEqual(
      [
        "utilityId",
        "period",
        "range",
        "feedStatus",
        "advisories",
        "resolvedAreas",
        "unresolvedCount",
      ].sort(),
    );
    expect(body.data.feedStatus).toEqual({ unscheduled: 1, scheduled: 0 });
    expect(body.data.unresolvedCount).toBe(1);
    expect(Object.keys(body.data.advisories[0]).sort()).toEqual(
      [
        "id",
        "kind",
        "feeder",
        "area",
        "status",
        "consumers",
        "purpose",
        "startsAt",
        "endsAt",
      ].sort(),
    );
    expect(Object.keys(body.data.resolvedAreas[0]).sort()).toEqual(
      [
        "outageId",
        "kind",
        "ongoing",
        "resolvedRecently",
        "placedBy",
        "pcodes",
        "municipalities",
        "unresolved",
      ].sort(),
    );
  });

  it("GET /outages accepts each period", async () => {
    for (const period of ["today", "this_week", "last_week"]) {
      expect((await call(`/outages?period=${period}`)).status).toBe(200);
    }
  });

  it("GET /outages rejects bad input with the fixed error body", async () => {
    await expectError(
      await call("/outages?utility=nope"),
      400,
      "INVALID_UTILITY",
      "utility must be an active utility id",
    );
    await expectError(
      await call("/outages?period=yesterday"),
      400,
      "INVALID_PERIOD",
      "period must be one of today, this_week, last_week",
    );
  });

  it("GET /uptime: summary shape and short cache", async () => {
    const response = await call("/uptime");
    expect(response.status).toBe(200);
    expectCommon(response);
    expect(response.headers.get("Cache-Control")).toBe(SHORT_CACHE);
    const body = await response.json();
    expect(body.meta).toMatchObject({
      utilityId: "beneco",
      window: "30d",
      mode: "summary",
      updatesPausedSince: null,
    });
    expect(Object.keys(body.data).sort()).toEqual(
      [
        "utilityId",
        "window",
        "from",
        "to",
        "bucketMs",
        "coverageStart",
        "outageRecord",
        "feeders",
        "planned",
        "unmapped",
        "unmappedCount",
        "barangayCount",
      ].sort(),
    );
  });

  it("GET /uptime?pcode: barangay shape, legacy codes accepted", async () => {
    const response = await call("/uptime?pcode=1401105006&window=90d");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.meta).toMatchObject({
      mode: "barangay",
      pcode: "1401105006",
      window: "90d",
    });
    expect(Object.keys(body.data).sort()).toEqual(
      [
        "utilityId",
        "window",
        "from",
        "to",
        "bucketMs",
        "coverageStart",
        "outageRecord",
        "barangay",
        "bars",
        "uptimePct",
        "downtimeMs",
        "outages",
        "possibleOutages",
        "notices",
        "planned",
      ].sort(),
    );
    expect(Object.keys(body.data.barangay).sort()).toEqual([
      "feeders",
      "municipality",
      "name",
      "pcode",
    ]);
  });

  it("GET /uptime rejects bad input and unknown places", async () => {
    await expectError(
      await call("/uptime?window=24h"),
      400,
      "INVALID_WINDOW",
      "window must be one of 7d, 30d, 90d",
    );
    await expectError(
      await call("/uptime?pcode=abc"),
      400,
      "INVALID_PCODE",
      "pcode must be a valid 10-digit PSGC",
    );
    await expectError(
      await call("/uptime?utility=nope"),
      400,
      "INVALID_UTILITY",
    );
    await expectError(await call("/uptime?pcode=1430300002"), 404, "NOT_FOUND");
  });

  it("hides failures behind a fixed 500 body", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const path of ["/outages", "/uptime"]) {
        const response = await call(path, "GET", true);
        await expectError(
          response,
          500,
          "INTERNAL_ERROR",
          "Internal server error",
        );
      }
    } finally {
      quiet.mockRestore();
    }
  });
});
