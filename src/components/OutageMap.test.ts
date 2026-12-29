import { describe, expect, it, vi } from "vitest";
import { validateMapSearch } from "../routes/map.tsx";
import { tallyStrokeColor } from "./area-overlay";
import {
  boundsFromFeatures,
  buildBoundaryFillOpacityExpression,
  buildOpacityExpression,
  clearSelectionOnLocate,
  diffFeatureIds,
  highlightBounds,
  resolveClickFit,
  selectedFeatureSet,
  tooltipLabels,
} from "./OutageMap.tsx";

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

describe("buildOpacityExpression", () => {
  const counts = new Map([
    ["1430300002", { ongoing: 1, resolvedRecently: 0, scheduled: 0 }],
  ]);

  it("drives selected and hover opacity from feature state", () => {
    const expression = buildOpacityExpression(
      counts,
      new Set(["1430300002"]),
      "adm4_psgc",
      "barangay",
      false,
    );
    expect(expression).toEqual([
      "case",
      ["boolean", ["feature-state", "selected"], false],
      0.85,
      ["boolean", ["feature-state", "hover"], false],
      0.9,
      ["match", ["get", "adm4_psgc"], 1430300002, 0.52 * 0.75, 0.52],
    ]);
  });

  it("dims the base opacity while an area is selected", () => {
    const normal = buildOpacityExpression(
      new Map(),
      new Set(),
      "adm4_psgc",
      "barangay",
      false,
    ) as unknown[];
    const dimmed = buildOpacityExpression(
      new Map(),
      new Set(),
      "adm4_psgc",
      "barangay",
      true,
    ) as unknown[];
    expect(normal[5]).toBe(0.52);
    expect(dimmed[5]).toBe(0.52 * 0.45);
  });
});

describe("buildBoundaryFillOpacityExpression", () => {
  it("tints selected areas and dims the rest when there is a selection", () => {
    expect(buildBoundaryFillOpacityExpression(false)).toEqual([
      "case",
      ["boolean", ["feature-state", "selected"], false],
      0.3,
      0.05,
    ]);
    expect(buildBoundaryFillOpacityExpression(true)).toEqual([
      "case",
      ["boolean", ["feature-state", "selected"], false],
      0.3,
      0.05 * 0.45,
    ]);
  });
});

describe("selectedFeatureSet and diffFeatureIds", () => {
  const sourceLayer = "PH_Adm4_BgySubMuns";

  it("only exposes pcodes of the active, visible level", () => {
    const selection = {
      level: "barangay" as const,
      pcodes: ["1430300002", "1430300003"],
    };
    expect(selectedFeatureSet(selection, "barangay", true)).toEqual({
      sourceLayer,
      ids: new Set([1430300002, 1430300003]),
    });
    expect(selectedFeatureSet(selection, "barangay", false).ids.size).toBe(0);
    expect(selectedFeatureSet(selection, "city", true).ids.size).toBe(0);
  });

  it("diffs additions and removals on the same source layer", () => {
    const prev = { sourceLayer, ids: new Set([1, 2]) };
    const next = { sourceLayer, ids: new Set([2, 3]) };
    expect(diffFeatureIds(prev, next)).toEqual({
      clear: [{ sourceLayer, id: 1 }],
      set: [{ sourceLayer, id: 3 }],
    });
  });

  it("clears the previous and sets the next layer when the level changes", () => {
    const prev = { sourceLayer, ids: new Set([1]) };
    const next = { sourceLayer: "PH_Adm3_MuniCities", ids: new Set([1, 2]) };
    expect(diffFeatureIds(prev, next)).toEqual({
      clear: [{ sourceLayer, id: 1 }],
      set: [
        { sourceLayer: "PH_Adm3_MuniCities", id: 1 },
        { sourceLayer: "PH_Adm3_MuniCities", id: 2 },
      ],
    });
  });
});

describe("resolveClickFit", () => {
  it("does not fit on the first observed area", () => {
    expect(resolveClickFit(undefined, "1430300002")).toEqual({
      seen: "1430300002",
      fit: null,
    });
  });

  it("fits when the top area node changes", () => {
    expect(resolveClickFit("1430300002", "1430300003")).toEqual({
      seen: "1430300003",
      fit: "1430300003",
    });
  });

  it("does not fit the same area twice, but fits after leaving and returning", () => {
    expect(resolveClickFit("1430300002", "1430300002").fit).toBeNull();
    const left = resolveClickFit("1430300002", null);
    expect(left).toEqual({ seen: null, fit: null });
    expect(resolveClickFit(left.seen, "1430300002").fit).toBe("1430300002");
  });
});

describe("clearSelectionOnLocate", () => {
  it("prefers the atomic URL clear callback", () => {
    const onClearSelection = vi.fn();
    const clearNodes = vi.fn();
    const clearFeeder = vi.fn();
    clearSelectionOnLocate({ onClearSelection, clearNodes, clearFeeder });
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(clearNodes).not.toHaveBeenCalled();
    expect(clearFeeder).not.toHaveBeenCalled();
  });

  it("falls back to clearing nodes and feeder separately", () => {
    const clearNodes = vi.fn();
    const clearFeeder = vi.fn();
    clearSelectionOnLocate({ clearNodes, clearFeeder });
    expect(clearNodes).toHaveBeenCalledTimes(1);
    expect(clearFeeder).toHaveBeenCalledTimes(1);
  });
});

describe("highlightBounds", () => {
  it("falls back to the tile-normalized PSGC for area bounds", () => {
    expect(
      highlightBounds(
        { level: "barangay", pcodes: ["1906601000"] },
        { "0906601000": [120, 5, 121, 6] },
      ),
    ).toEqual([
      [120, 5],
      [121, 6],
    ]);
  });

  it("unions multiple pcodes and skips entries missing from areaBounds", () => {
    expect(
      highlightBounds(
        { level: "barangay", pcodes: ["missing", "a", "b"] },
        { a: [120, 5, 121, 6], b: [119, 4, 122, 7] },
      ),
    ).toEqual([
      [119, 4],
      [122, 7],
    ]);
  });
});

describe("boundsFromFeatures", () => {
  it("computes bounding box across Polygon and MultiPolygon features", () => {
    expect(
      boundsFromFeatures([
        {
          geometry: {
            coordinates: [
              [
                [120.5, 16.4],
                [120.6, 16.4],
                [120.6, 16.5],
              ],
            ],
          },
        },
        {
          geometry: {
            coordinates: [
              [
                [
                  [120.4, 16.3],
                  [120.7, 16.6],
                ],
              ],
            ],
          },
        },
      ]),
    ).toEqual([
      [120.4, 16.3],
      [120.7, 16.6],
    ]);
  });

  it("returns null when no coordinates exist", () => {
    expect(boundsFromFeatures([])).toBeNull();
    expect(boundsFromFeatures([{ geometry: null }])).toBeNull();
  });
});
