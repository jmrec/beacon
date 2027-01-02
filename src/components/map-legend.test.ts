import { describe, expect, it } from "vitest";
import type { Outage, OutageFeed } from "../outages/types.ts";
import { summarizeMapLegend } from "./map-legend.ts";

const makeOutage = (id: number, status: Outage["status"]): Outage => ({
  id,
  kind: status.kind,
  feeder: "",
  area: "Sample Area",
  status,
  consumers: null,
  purpose: "Maintenance",
  startsAt: null,
  endsAt: null,
});

describe("summarizeMapLegend", () => {
  it("returns zeros when both feeds are empty", () => {
    const feed: OutageFeed = { unscheduled: [], scheduled: [] };
    expect(summarizeMapLegend(feed)).toEqual({
      active: 0,
      resolved: 0,
      scheduled: 0,
      unconfirmed: 0,
    });
  });

  it("counts active, resolved, and scheduled outages across both feeds", () => {
    const feed: OutageFeed = {
      unscheduled: [
        makeOutage(1, { kind: "unscheduled", state: "ongoing" }),
        makeOutage(2, { kind: "unscheduled", state: "restored" }),
      ],
      scheduled: [
        makeOutage(3, { kind: "scheduled", state: "ongoing" }),
        makeOutage(4, { kind: "scheduled", state: "completed" }),
        makeOutage(5, { kind: "scheduled", state: "scheduled" }),
        makeOutage(6, { kind: "scheduled", state: "cancelled" }),
      ],
    };
    expect(summarizeMapLegend(feed)).toEqual({
      active: 2,
      resolved: 2,
      scheduled: 1,
      unconfirmed: 0,
    });
  });

  it("counts unconfirmed outages in both feeds separately from active", () => {
    const feed: OutageFeed = {
      unscheduled: [
        makeOutage(1, { kind: "unscheduled", state: "unconfirmed" }),
        makeOutage(2, { kind: "unscheduled", state: "ongoing" }),
      ],
      scheduled: [makeOutage(3, { kind: "scheduled", state: "unconfirmed" })],
    };
    expect(summarizeMapLegend(feed)).toEqual({
      active: 1,
      resolved: 0,
      scheduled: 0,
      unconfirmed: 2,
    });
  });
});
