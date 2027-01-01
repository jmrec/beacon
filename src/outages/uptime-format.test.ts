import { describe, expect, it } from "vitest";
import {
  durationLabel,
  feederLabel,
  reportedOutagesLabel,
  uptimeLabel,
} from "./uptime-format.ts";

describe("feederLabel", () => {
  it("turns mapping ids back into the names residents see", () => {
    expect(feederLabel("FEEDER_03A")).toBe("Feeder 3A");
    expect(feederLabel("CIRCUIT_04")).toBe("Circuit 4");
    expect(feederLabel("FEEDER_DALICNO")).toBe("Dalicno");
  });
});

describe("reportedOutagesLabel", () => {
  it("counts reports without claiming the power stayed on", () => {
    expect(reportedOutagesLabel(0)).toBe("No outages reported");
    expect(reportedOutagesLabel(1)).toBe("1 outage reported");
    expect(reportedOutagesLabel(3)).toBe("3 outages reported");
  });
});

describe("durationLabel", () => {
  it("uses the two largest units", () => {
    expect(durationLabel(30_000)).toBe("under a minute");
    expect(durationLabel(45 * 60_000)).toBe("45m");
    expect(durationLabel(200 * 60_000)).toBe("3h 20m");
    expect(durationLabel(52 * 3_600_000)).toBe("2d 4h");
  });
});

describe("uptimeLabel", () => {
  it("never rounds a short outage up to 100%", () => {
    expect(uptimeLabel(100)).toBe("100%");
    expect(uptimeLabel(99.99)).toBe("99.9%");
    expect(uptimeLabel(97.04)).toBe("97.0%");
    expect(uptimeLabel(null)).toBe("No data");
  });
});
