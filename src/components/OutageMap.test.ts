import { describe, expect, it } from "vitest";
import { validateMapSearch } from "../routes/map.tsx";
import { tallyStrokeColor } from "./area-overlay";
import { tooltipLabels } from "./OutageMap.tsx";

describe("tooltipLabels", () => {
  it("repairs mojibake in PMTiles city and province names", () => {
    expect(
      tooltipLabels({ adm3_en: "City of BiÃ±an", adm2_en: "Laguna" }),
    ).toEqual({
      primary: "City of Biñan",
      secondary: "Laguna",
      tertiary: "",
    });
  });

  it("repairs mojibake in PMTiles barangay, city and province names", () => {
    expect(
      tooltipLabels({
        adm4_en: "BaÃ±ag",
        adm3_en: "Daraga",
        adm2_en: "Albay",
      }),
    ).toEqual({
      primary: "Bañag",
      secondary: "Daraga, Albay",
      tertiary: "",
    });
  });

  it("repairs mojibake in cityNames and provinceNames lookups", () => {
    const labels = tooltipLabels(
      { adm4_en: "BaÃ±ag", adm3_psgc: "0500501000", adm2_psgc: "0500500000" },
      { "0500501000": "DarÃ¡ga" },
      { "0500500000": "AlbÃ¡y" },
    );
    expect(labels.primary).toBe("Bañag");
    expect(labels.secondary).toBe("Darága, Albáy");
  });
});

describe("tallyStrokeColor", () => {
  it("returns the ongoing border color", () => {
    expect(
      tallyStrokeColor({ ongoing: 1, scheduled: 0, resolvedRecently: 0 }),
    ).toBe("#991b1b");
  });

  it("returns the scheduled border color", () => {
    expect(
      tallyStrokeColor({ ongoing: 0, scheduled: 2, resolvedRecently: 0 }),
    ).toBe("#1d4ed8");
  });

  it("returns the resolved border color", () => {
    expect(
      tallyStrokeColor({ ongoing: 0, scheduled: 0, resolvedRecently: 1 }),
    ).toBe("#15803d");
  });

  it("prefers ongoing over scheduled and resolved", () => {
    expect(
      tallyStrokeColor({ ongoing: 1, scheduled: 1, resolvedRecently: 1 }),
    ).toBe("#991b1b");
    expect(
      tallyStrokeColor({ ongoing: 0, scheduled: 1, resolvedRecently: 1 }),
    ).toBe("#1d4ed8");
  });

  it("returns null for zero counts", () => {
    expect(
      tallyStrokeColor({ ongoing: 0, scheduled: 0, resolvedRecently: 0 }),
    ).toBeNull();
  });
});

describe("validateMapSearch", () => {
  it("keeps scope=national when no outage, area, or feeder is targeted", () => {
    expect(validateMapSearch({ scope: "national" })).toEqual({
      v: undefined,
      f: undefined,
      scope: "national",
    });
  });

  it("drops scope=national when targeting an outage or area via v", () => {
    const v = JSON.stringify([
      { kind: "outage", outageId: 42, scheduled: true },
    ]);
    expect(validateMapSearch({ v, scope: "national" })).toEqual({
      v,
      f: undefined,
      scope: undefined,
    });
  });

  it("drops scope=national when targeting a feeder via f", () => {
    expect(validateMapSearch({ f: "F1", scope: "national" })).toEqual({
      v: undefined,
      f: "F1",
      scope: undefined,
    });
  });
});
