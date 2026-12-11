import { describe, expect, it } from "vitest";
import { pushNode, type SheetNode } from "./sheet.ts";

const gambang: SheetNode = {
  kind: "area",
  pcode: "PH0141104009",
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
