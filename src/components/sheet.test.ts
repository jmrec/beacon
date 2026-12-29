import { describe, expect, it } from "vitest";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import {
  affectedAreasOf,
  areaNote,
  areaOutageSummary,
  overlayFallbackStatus,
  pushNode,
  type SheetNode,
} from "./sheet.ts";

const gambang: SheetNode = {
  kind: "area",
  pcode: "1401104009",
  labels: { primary: "Gambang" },
};
const outage: SheetNode = { kind: "outage", outageId: 69433, scheduled: false };

describe("pushNode", () => {
  it("adds a node not yet on the trail", () => {
    expect(pushNode([gambang], outage)).toEqual([gambang, outage]);
  });

  it("returns to a node already on the trail instead of repeating it", () => {
    let trail: SheetNode[] = [gambang];
    for (let i = 0; i < 3; i++) {
      trail = pushNode(trail, outage);
      trail = pushNode(trail, { ...gambang, labels: { primary: "Gambang" } });
    }
    expect(trail).toEqual([gambang]);
    expect(pushNode(trail, outage)).toEqual([gambang, outage]);
  });

  it("tells a scheduled outage from an unscheduled one with the same id", () => {
    const scheduled: SheetNode = { ...outage, scheduled: true };
    expect(pushNode([gambang, outage], scheduled)).toHaveLength(3);
  });

  it("opens the feeder list on top of the trail, and only once", () => {
    const feeders: SheetNode = { kind: "feeders" };
    const trail = pushNode([gambang], feeders);
    expect(trail).toEqual([gambang, feeders]);
    expect(pushNode([...trail, outage], feeders)).toEqual(trail);
  });
});

describe("AI-matched and approximate rows", () => {
  const barangay = (pcode: string) => ({
    id: Number(pcode.slice(-3)),
    name: pcode,
    pcode,
    confidence: "high" as const,
    scope: { kind: "whole" as const },
  });
  const outage = (
    overrides: Partial<AreaOverlayOutage>,
  ): AreaOverlayOutage => ({
    key: "unscheduled:1",
    kind: "unscheduled",
    outageId: 1,
    ongoing: true,
    resolvedRecently: false,
    placedBy: "ai",
    unresolved: [],
    municipalities: [
      {
        id: 1,
        name: "Town",
        pcode: "1430300000",
        confidence: "high",
        scope: {
          kind: "included",
          barangays: [barangay("1430300002"), barangay("1430300050")],
        },
      },
    ],
    ...overrides,
  });
  const notes = (o: AreaOverlayOutage, level: "barangay" | "city") =>
    affectedAreasOf(o, level).map((a) => areaNote(o, a));

  it("labels only the barangays the AI added", () => {
    const o = outage({ aiPcodes: ["1430300050"] });
    expect(notes(o, "barangay")).toEqual([undefined, "AI-matched"]);
  });

  it("labels a city row whose municipality was added or widened, or that has an AI barangay", () => {
    expect(notes(outage({ aiPcodes: ["1430300000"] }), "city")).toEqual([
      "AI-matched",
    ]);
    expect(notes(outage({ aiPcodes: ["1430300050"] }), "city")).toEqual([
      "AI-matched",
    ]);
    expect(notes(outage({ aiPcodes: [] }), "city")).toEqual([undefined]);
  });

  it("labels nothing for a rules-only outage", () => {
    expect(notes(outage({ placedBy: "rules" }), "barangay")).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("calls every feeder row approximate", () => {
    const o = outage({ placedBy: "feeder" });
    expect(notes(o, "barangay")).toEqual(["Approximate", "Approximate"]);
    expect(notes(o, "city")).toEqual(["Approximate"]);
  });
});

describe("areaOutageSummary", () => {
  it("says there are no outages for an empty list", () => {
    expect(areaOutageSummary([])).toBe("No outages affecting this area.");
  });

  it("uses singular and plural for one bucket", () => {
    expect(areaOutageSummary(["ongoing"])).toBe("1 ongoing outage");
    expect(areaOutageSummary(["ongoing", "ongoing"])).toBe("2 ongoing outages");
    expect(areaOutageSummary(["scheduled"])).toBe("1 scheduled outage");
    expect(areaOutageSummary(["scheduled", "scheduled"])).toBe(
      "2 scheduled outages",
    );
    expect(areaOutageSummary(["restored"])).toBe("1 resolved outage");
    expect(areaOutageSummary(["restored", "completed"])).toBe(
      "2 resolved outages",
    );
    expect(areaOutageSummary(["cancelled"])).toBe("1 cancelled outage");
    expect(areaOutageSummary(["cancelled", "cancelled"])).toBe(
      "2 cancelled outages",
    );
    expect(
      areaOutageSummary(Array.from({ length: 9 }, () => "completed" as const)),
    ).toBe("9 resolved outages");
  });

  it("joins multiple non-zero buckets in ongoing, scheduled, resolved, cancelled order", () => {
    expect(
      areaOutageSummary([
        "cancelled",
        "completed",
        "restored",
        "scheduled",
        "scheduled",
        "ongoing",
      ]),
    ).toBe("1 ongoing, 2 scheduled, 2 resolved, 1 cancelled");
    expect(areaOutageSummary(["restored", "ongoing"])).toBe(
      "1 ongoing, 1 resolved",
    );
    expect(areaOutageSummary(["cancelled", "scheduled"])).toBe(
      "1 scheduled, 1 cancelled",
    );
  });
});

describe("overlayFallbackStatus", () => {
  const base: AreaOverlayOutage = {
    key: "unscheduled:1",
    kind: "unscheduled",
    outageId: 1,
    ongoing: false,
    resolvedRecently: false,
    placedBy: "rules",
    unresolved: [],
    municipalities: [],
  };

  it("returns ongoing when the overlay says it is ongoing", () => {
    expect(overlayFallbackStatus({ ...base, ongoing: true })).toBe("ongoing");
    expect(
      overlayFallbackStatus({ ...base, ongoing: true, kind: "scheduled" }),
    ).toBe("ongoing");
  });

  it("returns scheduled when the overlay says it is scheduled", () => {
    expect(
      overlayFallbackStatus({ ...base, scheduled: true, kind: "scheduled" }),
    ).toBe("scheduled");
  });

  it("falls back to completed for a scheduled-kind outage", () => {
    expect(overlayFallbackStatus({ ...base, kind: "scheduled" })).toBe(
      "completed",
    );
  });

  it("falls back to restored for an unscheduled-kind outage", () => {
    expect(overlayFallbackStatus(base)).toBe("restored");
  });
});
