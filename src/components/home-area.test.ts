import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  areaChoices,
  canBeHomeArea,
  findAreas,
  homeAreaUtilityId,
  isAreaForUtility,
  MAX_PINNED_AREAS,
  parsePinnedAreas,
  pinArea,
  readHomeArea,
  readPinnedAreas,
  saveHomeArea,
  shouldAskForHomeArea,
  skipHomeArea,
  unpinArea,
} from "./home-area.ts";

const gambang = { pcode: "1401104009", labels: { primary: "Gambang" } };

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    dispatchEvent: () => true,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("home area", () => {
  it("accepts a barangay or a municipality, not the province", () => {
    expect(canBeHomeArea("1401104009")).toBe(true);
    expect(canBeHomeArea("1401104000")).toBe(true);
    expect(canBeHomeArea("1401100000")).toBe(false);
  });

  it("saves, reads and clears the area", () => {
    expect(readHomeArea()).toBeNull();
    saveHomeArea(gambang);
    expect(readHomeArea()).toEqual(gambang);
    saveHomeArea(null);
    expect(readHomeArea()).toBeNull();
  });

  it("ignores a stored value it cannot use", () => {
    window.localStorage.setItem("beacon:home-area", "not json");
    expect(readHomeArea()).toBeNull();
    window.localStorage.setItem(
      "beacon:home-area",
      JSON.stringify({ pcode: "1401100000", labels: { primary: "Benguet" } }),
    );
    expect(readHomeArea()).toBeNull();
  });

  it("upgrades legacy PH14 home area entries to 10-digit PSGC", () => {
    window.localStorage.setItem(
      "beacon:home-area",
      JSON.stringify({
        pcode: "PH1401104009",
        labels: { primary: "Gambang" },
      }),
    );
    expect(readHomeArea()).toEqual(gambang);

    window.localStorage.setItem(
      "beacon:home-area",
      JSON.stringify({
        pcode: "PH1401102",
        labels: { primary: "Baguio City" },
      }),
    );
    expect(readHomeArea()?.pcode).toBe("1430300000");
  });

  it("defaults legacy entries to BENECO and checks the utility", () => {
    expect(homeAreaUtilityId(gambang)).toBe("beneco");
    expect(isAreaForUtility(gambang, "beneco")).toBe(true);
    expect(isAreaForUtility(gambang, "aleco")).toBe(false);

    const alecoArea = {
      pcode: "0500501000",
      labels: { primary: "Bacacay" },
      utilityId: "aleco",
    };
    expect(homeAreaUtilityId(alecoArea)).toBe("aleco");
    expect(isAreaForUtility(alecoArea, "aleco")).toBe(true);
    expect(isAreaForUtility(alecoArea, "beneco")).toBe(false);
  });

  it("keeps the utility with a saved area", () => {
    const alecoArea = {
      pcode: "0500501000",
      labels: { primary: "Bacacay" },
      utilityId: "aleco",
    };
    saveHomeArea(alecoArea);
    expect(readHomeArea()).toEqual(alecoArea);
  });
});

describe("area chooser", () => {
  const choices = areaChoices([
    {
      name: "Gambang",
      benecoName: "Proper Bagtangan Gambang",
      municipality: "Bakun",
      pcode: "1401104009",
    },
    {
      name: "Poblacion",
      benecoName: "Poblacion",
      municipality: "Bakun",
      pcode: "1401104010",
    },
    { name: "Nowhere", benecoName: "Nowhere", municipality: "Bakun" },
  ]);

  it("offers each barangay with a pcode and its municipality once", () => {
    expect(choices.map((c) => [c.kind, c.pcode])).toEqual([
      ["municipality", "1401104000"],
      ["barangay", "1401104009"],
      ["barangay", "1401104010"],
    ]);
  });

  it("finds by name, BENECO's name, or municipality, municipality first", () => {
    expect(findAreas(choices, "bak").map((c) => c.pcode)).toEqual([
      "1401104000",
      "1401104009",
      "1401104010",
    ]);
    expect(findAreas(choices, "gambang")[0].pcode).toBe("1401104009");
    expect(findAreas(choices, "  ")).toEqual([]);
  });

  it("stops asking once skipped or chosen", () => {
    expect(shouldAskForHomeArea()).toBe(true);
    skipHomeArea();
    expect(shouldAskForHomeArea()).toBe(false);
  });
});

describe("pinned areas", () => {
  it("pins, dedupes and unpins", () => {
    expect(pinArea(gambang)).toBe("added");
    expect(pinArea(gambang)).toBe("exists");
    expect(readPinnedAreas()).toEqual([gambang]);
    unpinArea(gambang.pcode);
    expect(readPinnedAreas()).toEqual([]);
  });

  it("drops invalid and duplicate entries when parsing", () => {
    const raw = JSON.stringify([
      gambang,
      gambang,
      { pcode: "1401100000", labels: { primary: "Province" } },
      { pcode: "1401104000", labels: {} },
      "nope",
    ]);
    expect(parsePinnedAreas(raw)).toEqual([gambang]);
    expect(parsePinnedAreas("not json")).toEqual([]);
    expect(parsePinnedAreas(null)).toEqual([]);
  });

  it("upgrades legacy pinned entries to 10-digit PSGC and drops duplicates after upgrade", () => {
    const raw = JSON.stringify([
      { pcode: "PH1401104009", labels: { primary: "Gambang" } },
      { pcode: "1401104009", labels: { primary: "Gambang" } },
      { pcode: "PH1401104010", labels: { primary: "Poblacion" } },
    ]);
    expect(parsePinnedAreas(raw)).toEqual([
      gambang,
      { pcode: "1401104010", labels: { primary: "Poblacion" } },
    ]);
  });

  it("stops at the cap", () => {
    for (let i = 0; i < MAX_PINNED_AREAS; i++) {
      const pcode = `14011040${String(i).padStart(2, "0")}`;
      expect(pinArea({ pcode, labels: { primary: `B${i}` } })).toBe("added");
    }
    expect(pinArea({ pcode: "1401105001", labels: { primary: "X" } })).toBe(
      "full",
    );
    expect(readPinnedAreas()).toHaveLength(MAX_PINNED_AREAS);
  });

  it("refuses an area that is not a barangay or municipality", () => {
    expect(
      pinArea({ pcode: "1401100000", labels: { primary: "Province" } }),
    ).toBe("failed");
  });

  it("stores the utility with pins and preserves other utilities when unpinning", () => {
    const aling = {
      pcode: "0500501000",
      labels: { primary: "Bacacay" },
      utilityId: "aleco",
    };
    expect(pinArea({ ...gambang, utilityId: "beneco" })).toBe("added");
    expect(pinArea(aling)).toBe("added");
    expect(readPinnedAreas()).toEqual([
      { ...gambang, utilityId: "beneco" },
      aling,
    ]);
    expect(unpinArea(aling.pcode)).toBe(true);
    expect(readPinnedAreas()).toEqual([{ ...gambang, utilityId: "beneco" }]);
  });
});

describe("storage failures", () => {
  it("reports failure instead of throwing", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
        removeItem: () => {},
      },
      dispatchEvent: () => true,
    });
    expect(pinArea(gambang)).toBe("failed");
    expect(saveHomeArea(gambang)).toBe(false);
    expect(unpinArea(gambang.pcode)).toBe(false);
  });
});
