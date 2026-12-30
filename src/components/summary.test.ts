import { describe, expect, it } from "vitest";
import { rangePresetSearch } from "#/outages/outage-range.ts";
import type { FeederUptime } from "#/outages/uptime.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import { areaStatus, leastReliable, summaryWindow } from "./summary.ts";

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
