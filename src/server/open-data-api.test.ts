import { describe, expect, it, vi } from "vitest";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import {
  clearGeoBundleCache,
  getPsgcGazetteer,
} from "../outages/geo-bundle.ts";
import { OverlayService } from "../outages/overlay.ts";
import { InMemoryOutageStore } from "../outages/store/memory-store.ts";
import type { OutageFeed } from "../outages/types.ts";
import {
  type BarangayUptime,
  type UptimeReport,
  UptimeService,
  type UptimeWindow,
} from "../outages/uptime.ts";
import { listActiveUtilities } from "../outages/utilities.ts";
import {
  handleOptionsRequest,
  handleOutagesRequest,
  handleUptimeRequest,
  handleUtilitiesRequest,
} from "./open-data-api.ts";

const NOW_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function get(url: string): Request {
  return new Request(url, { method: "GET" });
}

function expectOkHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(
    "application/json; charset=utf-8",
  );
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
    "GET, OPTIONS",
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
}

function expectErrorHeaders(response: Response) {
  expect(response.headers.get("Content-Type")).toBe(
    "application/json; charset=utf-8",
  );
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
    "GET, OPTIONS",
  );
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
}

const feed: OutageFeed = {
  unscheduled: [
    {
      id: 101,
      kind: "unscheduled",
      feeder: "FEEDER_03",
      area: "Baguio City: Asin",
      status: { kind: "unscheduled", state: "ongoing" },
      consumers: null,
      purpose: "Repair",
      startsAt: "2026-11-28T08:00:00+08:00",
      endsAt: null,
      restoredAheadAt: "2026-11-28T10:00:00+08:00",
    },
    {
      id: 102,
      kind: "unscheduled",
      feeder: "FEEDER_05",
      area: "Baguio City: Irisan",
      status: { kind: "unscheduled", state: "ongoing" },
      consumers: null,
      purpose: "Repair",
      startsAt: "2026-11-28T09:00:00+08:00",
      endsAt: null,
    },
  ],
  scheduled: [
    {
      id: 202,
      kind: "scheduled",
      feeder: "CIRCUIT_04",
      area: "Parts of Bangao, Buguias",
      status: { kind: "scheduled", state: "scheduled" },
      consumers: 186,
      purpose: "Maintenance",
      startsAt: "2026-11-29T08:00:00+08:00",
      endsAt: "2026-11-29T16:00:00+08:00",
    },
  ],
};

const overlay: AreaOverlayOutage[] = [
  {
    key: "unscheduled:101",
    kind: "unscheduled",
    outageId: 101,
    ongoing: true,
    resolvedRecently: false,
    placedBy: "rules",
    unresolved: ["Unread place", "Second unread place"],
    municipalities: [
      {
        id: 1401102,
        name: "Baguio City",
        pcode: "1430300000",
        confidence: "high",
        scope: {
          kind: "included",
          barangays: [
            {
              id: 2,
              name: "Asin",
              mention: "Asin",
              pcode: "1430300002",
              confidence: "high",
              scope: { kind: "whole" },
            },
          ],
        },
      },
    ],
  },
  {
    key: "scheduled:202",
    kind: "scheduled",
    outageId: 202,
    ongoing: false,
    resolvedRecently: false,
    placedBy: "feeder",
    aiPcodes: ["1401105006"],
    unresolved: [],
    municipalities: [
      {
        id: 1401105,
        name: "Buguias",
        pcode: "1401105000",
        confidence: "medium",
        scope: {
          kind: "included",
          barangays: [
            {
              id: 236,
              name: "Bangao",
              pcode: "1401105006",
              confidence: "medium",
              scope: { kind: "partial" },
            },
          ],
        },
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
  pairs: [
    {
      feeder: "CIRCUIT_04",
      barangayId: 236,
      barangay: "Bangao",
      municipality: "Buguias",
    },
  ],
  unmapped: [
    {
      kind: "scheduled",
      id: 7,
      feederRaw: "Feeder 7",
      area: "Unmapped place",
      startsAt: new Date("2026-11-27T00:00:00Z"),
      endsAt: new Date("2026-11-27T04:00:00Z"),
    },
    {
      kind: "unscheduled",
      id: 17,
      feederRaw: "Feeder 17",
      area: "Second unmapped place",
      startsAt: new Date("2026-11-27T01:00:00Z"),
      endsAt: new Date("2026-11-27T05:00:00Z"),
    },
  ],
  planned: [
    {
      id: 8,
      feeder: null,
      feederRaw: "Feeder 8",
      area: "Planned place",
      reason: "Maintenance",
      consumers: 12,
      startsAt: new Date("2026-11-29T00:00:00Z"),
      endsAt: new Date("2026-11-29T04:00:00Z"),
    },
  ],
};

const barangayReport: BarangayUptime = {
  window: "30d",
  from: new Date("2026-10-29T01:00:00Z"),
  to: new Date("2026-11-28T01:00:00Z"),
  bucketMs: 86_400_000,
  coverageStart: new Date("2026-10-01T00:00:00Z"),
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
  uptimePct: 100,
  downtimeMs: 0,
  outages: 2,
  possibleOutages: 5,
  notices: [
    {
      kind: "scheduled",
      id: 9,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: "Buguias: Bangao",
      reason: "Maintenance",
      startsAt: new Date("2026-11-28T00:00:00Z"),
      endsAt: new Date("2026-11-28T04:00:00Z"),
      reach: { kind: "named", scope: { kind: "whole" } },
    },
  ],
  planned: [
    {
      id: 10,
      feeder: "CIRCUIT_04",
      feederRaw: "Circuit 4",
      area: "Buguias: Bangao",
      reason: "Maintenance",
      consumers: 5,
      startsAt: new Date("2026-11-29T00:00:00Z"),
      endsAt: new Date("2026-11-29T04:00:00Z"),
      reach: { kind: "named", scope: { kind: "whole" } },
    },
  ],
};

describe("Open Data API", () => {
  describe("OPTIONS", () => {
    it("returns 204 with CORS headers", () => {
      const response = handleOptionsRequest();
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
        "GET, OPTIONS",
      );
      expect(response.headers.get("Access-Control-Max-Age")).toBe("86400");
      expect(response.body).toBeNull();
    });
  });

  describe("/api/v1/utilities", () => {
    it("lists active utilities with CORS and long cache headers", async () => {
      const response = handleUtilitiesRequest(
        get("http://localhost/api/v1/utilities"),
      );
      expectOkHeaders(response);
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=3600, s-maxage=86400",
      );

      const body = await response.json();
      expect(body.meta).toMatchObject({
        version: "v1",
        psgcVersion: "Q2_2024",
        attribution:
          "Beacon Open Data (unofficial; sourced from utility advisories)",
      });
      expect(body.meta.generatedAt).toMatch(NOW_ISO);
      const active = listActiveUtilities();
      expect(body.meta.count).toBe(active.length);
      expect(body.data).toHaveLength(active.length);
      expect(body.data[0]).toEqual({
        id: active[0].id,
        name: active[0].name,
        shortName: active[0].shortName,
        sourceType: active[0].sourceType,
        municipalities: active[0].municipalities,
        capabilities: active[0].capabilities,
        schedule: active[0].schedule,
        updatesPausedSince: null,
        historyAvailable: true,
        provenance: active[0].provenance,
      });
      const paused = body.data.find((u: { id: string }) => u.id === "aleco");
      expect(paused.updatesPausedSince).toMatch(NOW_ISO);
      expect(body.data.every((u: { active?: boolean }) => !u.active)).toBe(
        true,
      );
      expect(
        body.data.every((u: { providerSlug?: string }) => !u.providerSlug),
      ).toBe(true);
    });
  });

  describe("/api/v1/outages", () => {
    const services = {
      feed: { getFeed: vi.fn(async () => feed) },
      overlay: { getOverlay: vi.fn(async () => overlay) },
    };

    it("rejects an unknown or inactive utility with 400", async () => {
      const response = await handleOutagesRequest(
        get("http://localhost/api/v1/outages?utility=not-a-utility"),
        services,
      );
      expect(response.status).toBe(400);
      expectErrorHeaders(response);
      expect((await response.json()).error).toEqual({
        code: "INVALID_UTILITY",
        message: "utility must be an active utility id",
      });
      expect(services.feed.getFeed).not.toHaveBeenCalled();
    });

    it("rejects an invalid period with 400", async () => {
      const response = await handleOutagesRequest(
        get("http://localhost/api/v1/outages?period=yesterday"),
        services,
      );
      expect(response.status).toBe(400);
      expectErrorHeaders(response);
      expect((await response.json()).error).toMatchObject({
        code: "INVALID_PERIOD",
      });
      expect(services.feed.getFeed).not.toHaveBeenCalled();
    });

    it("returns the 200 envelope with advisories and resolved areas", async () => {
      const response = await handleOutagesRequest(
        get("http://localhost/api/v1/outages"),
        services,
      );
      expectOkHeaders(response);
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
      );
      expect(services.feed.getFeed).toHaveBeenCalledWith("today", "beneco");
      expect(services.overlay.getOverlay).toHaveBeenCalledWith(
        "today",
        "beneco",
      );

      const body = await response.json();
      expect(body.meta).toMatchObject({
        version: "v1",
        psgcVersion: "Q2_2024",
        attribution:
          "Beacon Open Data (unofficial; sourced from utility advisories)",
        utilityId: "beneco",
        period: "today",
      });
      expect(body.meta.generatedAt).toMatch(NOW_ISO);
      expect(body.data.utilityId).toBe("beneco");
      expect(body.data.period).toBe("today");
      expect(Date.parse(body.data.range.to)).toBeGreaterThan(
        Date.parse(body.data.range.from),
      );
      expect(body.data.feedStatus).toEqual({
        unscheduled: 2,
        scheduled: 1,
      });
      expect(body.data.advisories).toHaveLength(3);
      expect(body.data.advisories[0]).toMatchObject({
        id: 101,
        kind: "unscheduled",
        area: "Baguio City: Asin",
        restoredAheadAt: "2026-11-28T10:00:00+08:00",
      });
      expect(body.data.advisories[1]).not.toHaveProperty("restoredAheadAt");
      expect(body.data.advisories[2]).not.toHaveProperty("restoredAheadAt");
      expect(body.data.resolvedAreas).toEqual([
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
          unresolved: ["Unread place", "Second unread place"],
        },
        {
          outageId: 202,
          kind: "scheduled",
          ongoing: false,
          resolvedRecently: false,
          placedBy: "feeder",
          pcodes: ["1401105006"],
          municipalities: [
            {
              pcode: "1401105000",
              name: "Buguias",
              scope: { kind: "included" },
              barangays: [
                {
                  pcode: "1401105006",
                  name: "Bangao",
                  scope: { kind: "partial" },
                },
              ],
            },
          ],
          unresolved: [],
        },
      ]);
      expect(body.data.unresolvedCount).toBe(2);
      expect(body.data.resolvedAreas[0]).not.toHaveProperty("key");
      expect(body.data.resolvedAreas[0]).not.toHaveProperty("aiPcodes");
      const serialized = JSON.stringify(body.data);
      for (const key of [
        "pairs",
        "benecoName",
        "feederRaw",
        "mention",
        "timesConsistent",
      ]) {
        expect(serialized).not.toContain(`"${key}"`);
      }
      expect(body.data.resolvedAreas[0].municipalities[0]).not.toHaveProperty(
        "id",
      );
      expect(
        body.data.resolvedAreas[0].municipalities[0].barangays[0],
      ).not.toHaveProperty("mention");
    });

    it("expands whole municipalities and falls back to the municipality pcode", async () => {
      const atokPcodes = getPsgcGazetteer()
        .barangays.filter((barangay) => barangay.cityPcode === "1401101000")
        .map((barangay) => barangay.pcode);
      const wholeOverlay: AreaOverlayOutage[] = [
        {
          key: "scheduled:300",
          kind: "scheduled",
          outageId: 300,
          ongoing: false,
          resolvedRecently: false,
          placedBy: "rules",
          unresolved: [],
          municipalities: [
            {
              id: 1401101,
              name: "Atok",
              pcode: "1401101000",
              confidence: "high",
              scope: { kind: "whole" },
            },
            {
              id: 999999,
              name: "Nowhere",
              pcode: "9999999000",
              confidence: "medium",
              scope: { kind: "whole" },
            },
          ],
        },
      ];
      const custom = {
        feed: { getFeed: vi.fn(async () => feed) },
        overlay: { getOverlay: vi.fn(async () => wholeOverlay) },
      };
      const response = await handleOutagesRequest(
        get("http://localhost/api/v1/outages"),
        custom,
      );
      const body = await response.json();
      expect(body.data.resolvedAreas[0].pcodes).toEqual(
        [...atokPcodes, "9999999000"].sort(),
      );
    });

    it("includes excluded barangays and expands excluded municipalities", async () => {
      const bokodPcodes = getPsgcGazetteer()
        .barangays.filter((barangay) => barangay.cityPcode === "1401104000")
        .map((barangay) => barangay.pcode);
      const excludedOverlay: AreaOverlayOutage[] = [
        {
          key: "scheduled:301",
          kind: "scheduled",
          outageId: 301,
          ongoing: false,
          resolvedRecently: false,
          placedBy: "rules",
          unresolved: [],
          municipalities: [
            {
              id: 1401105,
              name: "Buguias",
              pcode: "1401105000",
              confidence: "high",
              scope: {
                kind: "included",
                barangays: [
                  {
                    id: 236,
                    name: "Bangao",
                    mention: "Bangao",
                    pcode: "1401105006",
                    confidence: "high",
                    scope: { kind: "excluded", areas: ["Sitio X"] },
                  },
                  {
                    id: 237,
                    name: "Bayan",
                    mention: "Bayan",
                    pcode: "1401105007",
                    confidence: "high",
                    scope: { kind: "included", areas: ["Purok 1"] },
                  },
                ],
              },
            },
            {
              id: 1401104,
              name: "Bokod",
              pcode: "1401104000",
              confidence: "high",
              scope: {
                kind: "excluded",
                barangays: [
                  {
                    id: 1,
                    name: "Poblacion",
                    pcode: "1401104001",
                    confidence: "high",
                    scope: { kind: "whole" },
                  },
                ],
              },
            },
          ],
        },
      ];
      const custom = {
        feed: { getFeed: vi.fn(async () => feed) },
        overlay: { getOverlay: vi.fn(async () => excludedOverlay) },
      };
      const response = await handleOutagesRequest(
        get("http://localhost/api/v1/outages"),
        custom,
      );
      const body = await response.json();
      expect(body.data.resolvedAreas[0].pcodes).toEqual(
        ["1401105006", "1401105007", ...bokodPcodes].sort(),
      );
      expect(body.data.resolvedAreas[0].municipalities[0].barangays).toEqual([
        {
          pcode: "1401105006",
          name: "Bangao",
          scope: { kind: "excluded", areas: ["Sitio X"] },
        },
        {
          pcode: "1401105007",
          name: "Bayan",
          scope: { kind: "included", areas: ["Purok 1"] },
        },
      ]);
      expect(body.data.resolvedAreas[0].municipalities[1]).toEqual({
        pcode: "1401104000",
        name: "Bokod",
        scope: { kind: "excluded" },
        barangays: [
          {
            pcode: "1401104001",
            name: "Poblacion",
            scope: { kind: "whole" },
          },
        ],
      });
    });

    it("forwards explicit utility and period query params", async () => {
      const other = listActiveUtilities().find((u) => u.id !== "beneco");
      const utilityId = other?.id ?? "beneco";
      await handleOutagesRequest(
        get(
          `http://localhost/api/v1/outages?utility=${utilityId}&period=last_week`,
        ),
        services,
      );
      expect(services.feed.getFeed).toHaveBeenCalledWith(
        "last_week",
        utilityId,
      );
      expect(services.overlay.getOverlay).toHaveBeenCalledWith(
        "last_week",
        utilityId,
      );
    });

    it("sanitizes service failures as a 500 without leaking paths", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const failing = {
          feed: {
            getFeed: vi.fn(async () => {
              throw new Error("ENOENT /srv/beacon/private.sqlite");
            }),
          },
          overlay: { getOverlay: vi.fn(async () => overlay) },
        };
        const response = await handleOutagesRequest(
          get("http://localhost/api/v1/outages"),
          failing,
        );
        expect(response.status).toBe(500);
        expectErrorHeaders(response);
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        const text = await response.text();
        expect(text).not.toContain("/srv/beacon");
        expect(JSON.parse(text)).toEqual({
          error: { code: "INTERNAL_ERROR", message: "Internal server error" },
        });
        expect(errorSpy).toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    });

    it("returns a short static 400 message for a long script utility query", async () => {
      const malicious = `<script>alert(1)</script>${"a".repeat(600)}`;
      const response = await handleOutagesRequest(
        get(
          `http://localhost/api/v1/outages?utility=${encodeURIComponent(malicious)}`,
        ),
        services,
      );
      expect(response.status).toBe(400);
      expectErrorHeaders(response);
      const body = await response.json();
      expect(body.error).toEqual({
        code: "INVALID_UTILITY",
        message: "utility must be an active utility id",
      });
      expect(body.error.message.length).toBeLessThan(200);
      expect(JSON.stringify(body)).not.toContain("<script>");
    });
  });

  describe("/api/v1/uptime", () => {
    const services = {
      uptime: {
        getUptime: vi.fn(async () => report),
        getBarangayUptime: vi.fn(
          async (
            window: UptimeWindow,
            pcode: string,
          ): Promise<BarangayUptime> => ({
            ...barangayReport,
            window,
            barangay: { ...barangayReport.barangay, pcode },
          }),
        ),
        listBarangays: vi.fn(async () => [
          {
            id: 236,
            name: "Bangao",
            benecoName: "Bangao",
            municipality: "Buguias",
            pcode: "1401105006",
            feeders: ["CIRCUIT_04"],
          },
        ]),
      },
    };

    it("rejects an invalid utility, window, or pcode with 400", async () => {
      for (const query of [
        "utility=not-a-utility",
        "window=24h",
        "window=1y",
        "pcode=12345",
        "pcode=PH9999999999",
        "pcode=",
      ]) {
        const response = await handleUptimeRequest(
          get(`http://localhost/api/v1/uptime?${query}`),
          services,
        );
        expect(response.status, query).toBe(400);
        expectErrorHeaders(response);
        const body = await response.json();
        expect(body.error.code).toBeTruthy();
        expect(body.error.message).toBeTruthy();
      }
      expect(services.uptime.getUptime).not.toHaveBeenCalled();
      expect(services.uptime.getBarangayUptime).not.toHaveBeenCalled();
    });

    it("returns 404 when the pcode is not in the utility", async () => {
      const missing = {
        uptime: {
          ...services.uptime,
          getBarangayUptime: vi.fn(async () => null),
        },
      };
      const response = await handleUptimeRequest(
        get("http://localhost/api/v1/uptime?pcode=9999999999"),
        missing,
      );
      expect(response.status).toBe(404);
      expectErrorHeaders(response);
      expect((await response.json()).error).toMatchObject({
        code: "NOT_FOUND",
      });
      expect(missing.uptime.getBarangayUptime).toHaveBeenCalledWith(
        "30d",
        "9999999999",
        "beneco",
      );
    });

    it("returns the utility summary report with barangay count", async () => {
      const response = await handleUptimeRequest(
        get("http://localhost/api/v1/uptime"),
        services,
      );
      expectOkHeaders(response);
      expect(response.headers.get("Cache-Control")).toBe(
        "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
      );
      expect(services.uptime.getUptime).toHaveBeenCalledWith("30d", "beneco");

      const body = await response.json();
      expect(body.meta).toMatchObject({
        version: "v1",
        psgcVersion: "Q2_2024",
        utilityId: "beneco",
        window: "30d",
        mode: "summary",
      });
      expect(body.data).toMatchObject({
        utilityId: "beneco",
        window: "30d",
        feeders: [],
        barangayCount: 1,
      });
      expect(body.data.from).toBe(report.from.toISOString());
      expect(body.data.to).toBe(report.to.toISOString());
      expect(body.data.coverageStart).toBe(report.coverageStart?.toISOString());
      expect(body.data.unmappedCount).toBe(2);
      expect(body.data.unmapped).toEqual([
        {
          kind: "scheduled",
          id: 7,
          area: "Unmapped place",
          startsAt: "2026-11-27T00:00:00.000Z",
          endsAt: "2026-11-27T04:00:00.000Z",
        },
        {
          kind: "unscheduled",
          id: 17,
          area: "Second unmapped place",
          startsAt: "2026-11-27T01:00:00.000Z",
          endsAt: "2026-11-27T05:00:00.000Z",
        },
      ]);
      expect(body.data.planned).toEqual([
        {
          id: 8,
          feeder: null,
          area: "Planned place",
          consumers: 12,
          startsAt: "2026-11-29T00:00:00.000Z",
          endsAt: "2026-11-29T04:00:00.000Z",
        },
      ]);
      expect(body.data).not.toHaveProperty("pairs");
      expect(body.data.unmapped[0]).not.toHaveProperty("feederRaw");
      expect(body.data.planned[0]).not.toHaveProperty("feederRaw");
      expect(body.data.planned[0]).not.toHaveProperty("reason");
      const serialized = JSON.stringify(body.data);
      for (const key of [
        "pairs",
        "benecoName",
        "feederRaw",
        "mention",
        "timesConsistent",
      ]) {
        expect(serialized).not.toContain(`"${key}"`);
      }
    });

    it("returns barangay uptime and normalizes legacy pcodes", async () => {
      const response = await handleUptimeRequest(
        get("http://localhost/api/v1/uptime?window=7d&pcode=PH1401102002"),
        services,
      );
      expectOkHeaders(response);
      expect(services.uptime.getBarangayUptime).toHaveBeenCalledWith(
        "7d",
        "1430300002",
        "beneco",
      );

      const body = await response.json();
      expect(body.meta).toMatchObject({
        utilityId: "beneco",
        window: "7d",
        mode: "barangay",
        pcode: "1430300002",
      });
      expect(body.data).toMatchObject({
        utilityId: "beneco",
        window: "7d",
        outageRecord: "complete",
        uptimePct: 100,
        outages: 2,
        possibleOutages: 5,
        barangay: { pcode: "1430300002", name: "Bangao" },
      });
      expect(body.data.coverageStart).toBe(
        barangayReport.coverageStart?.toISOString(),
      );
      expect(body.data.barangay).toEqual({
        pcode: "1430300002",
        name: "Bangao",
        municipality: "Buguias",
        feeders: ["CIRCUIT_04"],
      });
      expect(body.data.notices[0]).toEqual({
        kind: "scheduled",
        id: 9,
        feeder: "CIRCUIT_04",
        area: "Buguias: Bangao",
        startsAt: "2026-11-28T00:00:00.000Z",
        endsAt: "2026-11-28T04:00:00.000Z",
      });
      expect(body.data.planned[0]).toEqual({
        id: 10,
        feeder: "CIRCUIT_04",
        area: "Buguias: Bangao",
        consumers: 5,
        startsAt: "2026-11-29T00:00:00.000Z",
        endsAt: "2026-11-29T04:00:00.000Z",
      });
      const serialized = JSON.stringify(body.data);
      for (const key of [
        "pairs",
        "benecoName",
        "feederRaw",
        "mention",
        "timesConsistent",
        "reach",
      ]) {
        expect(serialized).not.toContain(`"${key}"`);
      }
      expect(body.data.barangay).not.toHaveProperty("id");
      expect(body.data.notices[0]).not.toHaveProperty("reason");
      expect(body.data.planned[0]).not.toHaveProperty("reason");
    });

    it("forwards explicit utility and window query params", async () => {
      const other = listActiveUtilities().find((u) => u.id !== "beneco");
      const utilityId = other?.id ?? "beneco";
      await handleUptimeRequest(
        get(`http://localhost/api/v1/uptime?utility=${utilityId}&window=90d`),
        services,
      );
      expect(services.uptime.getUptime).toHaveBeenCalledWith("90d", utilityId);
    });

    it("sanitizes service failures as a 500 without leaking paths", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const failing = {
          uptime: {
            getUptime: vi.fn(async () => {
              throw new Error("ENOENT /srv/beacon/private.sqlite");
            }),
            getBarangayUptime: vi.fn(),
            listBarangays: vi.fn(),
          },
        };
        const response = await handleUptimeRequest(
          get("http://localhost/api/v1/uptime"),
          failing,
        );
        expect(response.status).toBe(500);
        expectErrorHeaders(response);
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        const text = await response.text();
        expect(text).not.toContain("/srv/beacon");
        expect(JSON.parse(text)).toEqual({
          error: { code: "INTERNAL_ERROR", message: "Internal server error" },
        });
        expect(errorSpy).toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});

describe("production geo loading", () => {
  const clock = { now: () => new Date("2026-12-29T04:00:00Z") };

  async function withProductionFetch(run: (calls: string[]) => Promise<void>) {
    const originalVitest = process.env.VITEST;
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.VITEST = "false";
    process.env.NODE_ENV = "production";
    clearGeoBundleCache();
    const calls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        calls.push(String(input));
        return new Response("missing", { status: 404 });
      });
    try {
      await run(calls);
    } finally {
      fetchSpy.mockRestore();
      clearGeoBundleCache();
      if (originalVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = originalVitest;
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
    }
  }

  it("OverlayService fetches only the utility slice and degrades on 404", async () => {
    await withProductionFetch(async (calls) => {
      const store = new InMemoryOutageStore();
      const outages = await new OverlayService({ store, clock }).getOverlay(
        "today",
        "aleco",
      );
      expect(outages).toEqual([]);
      expect(calls).toEqual([
        expect.stringMatching(/\/geo\/utilities\/aleco\.json$/),
      ]);
      expect(
        calls.some((url) => url.includes("beacon-psgc-gazetteer.json")),
      ).toBe(false);
    });
  });

  it("UptimeService fetches only the utility slice and degrades on 404", async () => {
    await withProductionFetch(async (calls) => {
      const store = new InMemoryOutageStore();
      const barangays = await new UptimeService({
        store,
        clock,
      }).listBarangays("aleco");
      expect(barangays).toEqual([]);
      expect(calls).toEqual([
        expect.stringMatching(/\/geo\/utilities\/aleco\.json$/),
      ]);
      expect(
        calls.some((url) => url.includes("beacon-psgc-gazetteer.json")),
      ).toBe(false);
    });
  });
});
