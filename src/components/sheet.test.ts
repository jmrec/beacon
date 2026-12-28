import { describe, expect, it } from "vitest";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import {
  affectedAreasOf,
  areaNote,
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
