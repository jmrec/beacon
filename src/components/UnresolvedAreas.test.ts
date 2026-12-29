import { describe, expect, it } from "vitest";
import type { Outage, OutageFeed } from "#/outages/types.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import { collect } from "./UnresolvedAreas.tsx";

function outage(overrides: Partial<Outage>): Outage {
  return {
    id: 1,
    kind: "unscheduled",
    feeder: "",
    area: "",
    status: { kind: "unscheduled", state: "ongoing" },
    consumers: null,
    purpose: "",
    startsAt: null,
    endsAt: null,
    ...overrides,
  };
}

function overlay(overrides: Partial<AreaOverlayOutage>): AreaOverlayOutage {
  return {
    key: "unscheduled:1",
    kind: "unscheduled",
    outageId: 1,
    municipalities: [],
    unresolved: ["Barangay A"],
    ongoing: false,
    resolvedRecently: false,
    placedBy: "rules",
    ...overrides,
  };
}

const feed = (outages: Outage[]): OutageFeed => ({
  unscheduled: outages.filter((o) => o.kind === "unscheduled"),
  scheduled: outages.filter((o) => o.kind === "scheduled"),
});

describe("collect", () => {
  it("uses the feeder and Ongoing state for a BENECO outage", () => {
    const entries = collect(
      [overlay({ key: "unscheduled:10", outageId: 10, ongoing: true })],
      feed([outage({ id: 10, feeder: "FEEDER_05" })]),
    );
    expect(entries).toEqual([
      {
        key: "unscheduled:10",
        feeder: "FEEDER_05",
        state: "Ongoing",
        areas: ["Barangay A"],
      },
    ]);
  });

  it("uses Advisory and Scheduled for a non-BENECO scheduled outage with no feeder", () => {
    const entries = collect(
      [
        overlay({
          key: "aleco:scheduled:42",
          kind: "scheduled",
          outageId: 42,
          scheduled: true,
        }),
      ],
      feed([
        outage({
          id: 42,
          kind: "scheduled",
          feeder: "",
          status: { kind: "scheduled", state: "scheduled" },
        }),
      ]),
    );
    expect(entries).toEqual([
      {
        key: "aleco:scheduled:42",
        feeder: "Advisory",
        state: "Scheduled",
        areas: ["Barangay A"],
      },
    ]);
  });

  it("uses Advisory and Ongoing for a non-BENECO ongoing outage with no feeder", () => {
    const entries = collect(
      [
        overlay({
          key: "aleco:unscheduled:43",
          outageId: 43,
          ongoing: true,
        }),
      ],
      feed([outage({ id: 43, kind: "unscheduled", feeder: "   " })]),
    );
    expect(entries).toEqual([
      {
        key: "aleco:unscheduled:43",
        feeder: "Advisory",
        state: "Ongoing",
        areas: ["Barangay A"],
      },
    ]);
  });

  it("uses Unknown feeder and Restored when no matching outage exists", () => {
    const entries = collect(
      [overlay({ key: "unscheduled:99", outageId: 99 })],
      feed([outage({ id: 1 })]),
    );
    expect(entries).toEqual([
      {
        key: "unscheduled:99",
        feeder: "Unknown feeder",
        state: "Restored",
        areas: ["Barangay A"],
      },
    ]);
  });
});
