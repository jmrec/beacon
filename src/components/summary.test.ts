import { describe, expect, it } from "vitest";
import { rangePresetSearch } from "#/outages/outage-range.ts";
import type { BarangayUptime, FeederUptime } from "#/outages/uptime.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import {
  type AreaOutage,
  type AreaStatus,
  areaStatus,
  areaStatusText,
  areaSubline,
  combineAreaStatus,
  leastReliable,
  pickUptimeReport,
  summaryWindow,
} from "./summary.ts";

const IRISAN = "1430300050";
const BAGUIO = "1430300000";

function outage(
  id: number,
  flags: { ongoing: boolean; resolvedRecently: boolean },
  scope: "whole" | "partial" = "whole",
): AreaOverlayOutage {
  return {
    key: `unscheduled:${id}`,
    kind: "unscheduled",
    placedBy: "rules",
    outageId: id,
    unresolved: [],
    municipalities: [
      {
        id: 1,
        name: "Baguio City",
        pcode: BAGUIO,
        confidence: "high",
        scope: {
          kind: "included",
          barangays: [
            {
              id: 2,
              name: "Irisan",
              pcode: IRISAN,
              confidence: "high",
              scope: { kind: scope },
            },
          ],
        },
      },
    ],
    ...flags,
  } as AreaOverlayOutage;
}

const feeder = (id: string, uptimePct: number | null, outages: number) =>
  ({ feeder: id, uptimePct, outages, bars: [], downtimeMs: 0 }) as FeederUptime;

describe("summaryWindow", () => {
  const NOW = new Date("2026-12-31T12:00:00+08:00");

  it("uses 24 hours for Today and 7 days for every other range", () => {
    expect(summaryWindow({}, NOW)).toBe("24h");
    expect(summaryWindow({ from: "2026-12-31", to: "2026-12-31" }, NOW)).toBe(
      "24h",
    );
    expect(summaryWindow(rangePresetSearch("today", NOW), NOW)).toBe("24h");
    expect(summaryWindow(rangePresetSearch("last_7_days", NOW), NOW)).toBe(
      "7d",
    );
    expect(summaryWindow(rangePresetSearch("last_14_days", NOW), NOW)).toBe(
      "7d",
    );
    expect(summaryWindow(rangePresetSearch("last_month", NOW), NOW)).toBe("7d");
    expect(summaryWindow(rangePresetSearch("last_year", NOW), NOW)).toBe("7d");
    expect(summaryWindow({ range: "all" }, NOW)).toBe("7d");
    expect(summaryWindow({ from: "2026-12-01", to: "2026-12-10" }, NOW)).toBe(
      "7d",
    );
    expect(summaryWindow({ from: "2026-01-01" }, NOW)).toBe("7d");
  });
});

describe("areaStatus", () => {
  it("splits ongoing and recently restored outages for a barangay", () => {
    const status = areaStatus(
      [
        outage(1, { ongoing: true, resolvedRecently: false }, "partial"),
        outage(2, { ongoing: false, resolvedRecently: true }),
        outage(3, { ongoing: false, resolvedRecently: false }),
      ],
      IRISAN,
    );
    expect(status.ongoing.map((o) => [o.outage.outageId, o.partial])).toEqual([
      [1, true],
    ]);
    expect(status.restored.map((o) => o.outage.outageId)).toEqual([2]);
  });

  it("matches a municipality home area", () => {
    const status = areaStatus(
      [outage(1, { ongoing: true, resolvedRecently: false })],
      BAGUIO,
    );
    expect(status.ongoing).toHaveLength(1);
  });

  it("finds nothing for another area", () => {
    const status = areaStatus(
      [outage(1, { ongoing: true, resolvedRecently: false })],
      "1430300099",
    );
    expect(status).toEqual({ ongoing: [], restored: [] });
  });
});

const entry = (id: number, partial = false): AreaOutage => ({
  outage: outage(
    id,
    { ongoing: true, resolvedRecently: false },
    partial ? "partial" : "whole",
  ),
  partial,
});

describe("combineAreaStatus", () => {
  it("flattens ongoing and restored in part order, tagged with their utility", () => {
    const beneco: AreaStatus = {
      ongoing: [entry(1), entry(2, true)],
      restored: [entry(3)],
    };
    const other: AreaStatus = { ongoing: [entry(4)], restored: [entry(5)] };
    const empty: AreaStatus = { ongoing: [], restored: [] };

    const combined = combineAreaStatus([
      { utilityId: "beneco", status: beneco },
      { utilityId: "other", status: empty },
      { utilityId: "third", status: other },
    ]);

    expect(
      combined.ongoing.map((o) => [o.utilityId, o.outage.outageId, o.partial]),
    ).toEqual([
      ["beneco", 1, false],
      ["beneco", 2, true],
      ["third", 4, false],
    ]);
    expect(
      combined.restored.map((o) => [o.utilityId, o.outage.outageId]),
    ).toEqual([
      ["beneco", 3],
      ["third", 5],
    ]);
  });

  it("copies entries instead of mutating the parts", () => {
    const part: AreaStatus = { ongoing: [entry(1)], restored: [] };
    const combined = combineAreaStatus([{ utilityId: "beneco", status: part }]);

    expect(combined.ongoing[0]).not.toBe(part.ongoing[0]);
    expect(combined.ongoing[0]).toEqual({
      ...part.ongoing[0],
      utilityId: "beneco",
    });
    expect("utilityId" in part.ongoing[0]).toBe(false);
  });

  it("returns empty lists when there are no parts", () => {
    expect(combineAreaStatus([])).toEqual({ ongoing: [], restored: [] });
  });
});

describe("areaStatusText", () => {
  it("shows an ongoing outage above every other state", () => {
    expect(areaStatusText({ ongoing: 1 })).toBe("Outage now");
    expect(
      areaStatusText({
        ongoing: 2,
        restored: 1,
        pending: true,
        failed: true,
        scheduledOnly: true,
      }),
    ).toBe("Outage now");
  });

  it("returns null while pending and nothing ongoing is known", () => {
    expect(areaStatusText({ pending: true })).toBeNull();
    expect(areaStatusText({ pending: true, failed: true })).toBeNull();
    expect(areaStatusText({ pending: true, restored: 1 })).toBeNull();
  });

  it("reports unavailable when failed and nothing ongoing is known", () => {
    expect(areaStatusText({ failed: true })).toBe("Status unavailable");
    expect(areaStatusText({ failed: true, restored: 1 })).toBe(
      "Status unavailable",
    );
    expect(areaStatusText({ failed: true, scheduledOnly: true })).toBe(
      "Status unavailable",
    );
  });

  it("claims no current status while updates are paused", () => {
    expect(areaStatusText({ paused: true })).toBe("Updates paused");
    expect(areaStatusText({ paused: true, restored: 1 })).toBe(
      "Updates paused",
    );
  });

  it("shows restored when nothing is ongoing or pending", () => {
    expect(areaStatusText({ restored: 1 })).toBe("Restored");
    expect(areaStatusText({ restored: 1, scheduledOnly: true })).toBe(
      "Restored",
    );
  });

  it("shows no scheduled outage when every utility is schedule-only", () => {
    expect(areaStatusText({ scheduledOnly: true })).toBe("No scheduled outage");
  });

  it("says none was reported, never that there is no outage", () => {
    expect(areaStatusText({})).toBe("No outage reported");
    expect(areaStatusText({ ongoing: 0, restored: 0 })).toBe(
      "No outage reported",
    );
    expect(areaStatusText({ scheduledOnly: false })).toBe("No outage reported");
  });
});

describe("areaSubline", () => {
  it("joins the parent place labels under the name", () => {
    expect(
      areaSubline(
        { primary: "Irisan", secondary: "Baguio City", tertiary: "Benguet" },
        IRISAN,
      ),
    ).toBe("Baguio City, Benguet");
    expect(
      areaSubline({ primary: "Baguio City", secondary: "Benguet" }, BAGUIO),
    ).toBe("Benguet");
  });

  it("falls back to the area level when there are no parent labels", () => {
    expect(areaSubline({ primary: "Irisan" }, IRISAN)).toBe("Barangay");
    expect(areaSubline({ primary: "Baguio City" }, BAGUIO)).toBe(
      "City or municipality",
    );
    expect(areaSubline({ primary: "Benguet" }, "1401100000")).toBe("Province");
    expect(areaSubline({ primary: "Nowhere" }, "bad")).toBe("Area");
  });
});

describe("leastReliable", () => {
  it("ranks by uptime, then outages, skipping feeders without outages or data", () => {
    const ranked = leastReliable(
      [
        feeder("A", 99, 1),
        feeder("B", 92, 2),
        feeder("C", 92, 4),
        feeder("D", 100, 0),
        feeder("E", null, 0),
      ],
      3,
    );
    expect(ranked.map((f) => f.feeder)).toEqual(["C", "B", "A"]);
  });
});

function uptimeReport(uptimePct: number | null): BarangayUptime {
  return {
    window: "24h",
    from: new Date("2026-12-30T00:00:00Z"),
    to: new Date("2026-12-31T00:00:00Z"),
    bucketMs: 3_600_000,
    coverageStart: null,
    outageRecord: "complete",
    barangay: {
      id: 1,
      name: "Irisan",
      benecoName: "Irisan",
      municipality: "Baguio City",
      pcode: IRISAN,
      feeders: ["F1"],
    },
    bars: [],
    uptimePct,
    downtimeMs: 0,
    outages: 0,
    possibleOutages: 0,
    notices: [],
    planned: [],
  };
}

describe("pickUptimeReport", () => {
  it("picks the first report with a numeric uptime over earlier null data", () => {
    const empty = uptimeReport(null);
    const numeric = uptimeReport(97.5);
    const later = uptimeReport(88);

    expect(
      pickUptimeReport([{ data: empty }, { data: numeric }, { data: later }]),
    ).toEqual({ index: 1, report: numeric });
  });

  it("falls back to the first non-null report when every uptime is null", () => {
    const first = uptimeReport(null);
    const second = uptimeReport(null);

    expect(
      pickUptimeReport([
        { data: null },
        { data: undefined },
        { data: first },
        { data: second },
      ]),
    ).toEqual({ index: 2, report: first });
  });

  it("returns null when no utility has a report yet", () => {
    expect(pickUptimeReport([])).toBeNull();
    expect(pickUptimeReport([{ data: null }, { data: undefined }])).toBeNull();
    expect(pickUptimeReport([{}])).toBeNull();
  });
});
