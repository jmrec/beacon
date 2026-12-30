import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  areaUtilityIds,
  canBeHomeArea,
  isAreaForUtility,
  MAX_PINNED_AREAS,
  parsePinnedAreas,
  pinArea,
  preferredUtilityForArea,
  readHomeArea,
  readPinnedAreas,
  saveHomeArea,
  servingUtilityIds,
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
  it("accepts a barangay, a city or a province, but not an invalid pcode", () => {
    expect(canBeHomeArea("1401104009")).toBe(true);
    expect(canBeHomeArea("1401104000")).toBe(true);
    expect(canBeHomeArea("1401100000")).toBe(true);
    expect(canBeHomeArea("140110000")).toBe(false);
    expect(canBeHomeArea("not a pcode")).toBe(false);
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
      JSON.stringify({ pcode: "140110000", labels: { primary: "Benguet" } }),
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

  it("keeps the utility with a saved area", () => {
    const alecoArea = {
      pcode: "0500501000",
      labels: { primary: "Bacacay" },
      utilityId: "aleco",
    };
    saveHomeArea(alecoArea);
    expect(readHomeArea()).toEqual(alecoArea);
  });

  it("stops asking once skipped or chosen", () => {
    expect(shouldAskForHomeArea()).toBe(true);
    skipHomeArea();
    expect(shouldAskForHomeArea()).toBe(false);
  });
});

describe("serving utilities", () => {
  it("derives utilities from the utility catalog for every level", () => {
    expect(servingUtilityIds("1401104009")).toEqual(["beneco"]);
    expect(servingUtilityIds("0305405000")).toEqual(["meralco", "pelco-i"]);
    const cebu = servingUtilityIds("0702200000");
    expect(cebu).toHaveLength(7);
    expect(cebu).toEqual([
      "veco",
      "banelco",
      "cebeco-i",
      "cebeco-ii",
      "cebeco-iii",
      "celco",
      "meco",
    ]);
    expect(servingUtilityIds("1381300000")).toEqual(["meralco"]);
  });

  it("uses the fallback only when no active utility serves the pcode", () => {
    expect(servingUtilityIds("1600101000")).toEqual([]);
    expect(servingUtilityIds("1600101000", "beneco")).toEqual(["beneco"]);
    expect(servingUtilityIds("not-a-pcode", "beneco")).toEqual(["beneco"]);
    expect(servingUtilityIds("not-a-pcode", "no-such-utility")).toEqual([]);
    expect(servingUtilityIds("1401104009", "aleco")).toEqual(["beneco"]);
    expect(servingUtilityIds("0305405000", "beneco")).toEqual([
      "meralco",
      "pelco-i",
    ]);
  });

  it("areaUtilityIds uses the saved utilityId only as a fallback", () => {
    expect(areaUtilityIds(gambang)).toEqual(["beneco"]);
    expect(areaUtilityIds({ ...gambang, utilityId: "aleco" })).toEqual([
      "beneco",
    ]);
    expect(
      areaUtilityIds({
        pcode: "1600101000",
        labels: { primary: "Nowhere" },
        utilityId: "aleco",
      }),
    ).toEqual(["aleco"]);
  });

  it("isAreaForUtility checks membership in the serving utilities", () => {
    expect(isAreaForUtility(gambang, "beneco")).toBe(true);
    expect(isAreaForUtility(gambang, "aleco")).toBe(false);
    const shared = {
      pcode: "0305405000",
      labels: { primary: "San Simon" },
      utilityId: "beneco",
    };
    expect(isAreaForUtility(shared, "beneco")).toBe(false);
    expect(isAreaForUtility(shared, "meralco")).toBe(true);
    expect(isAreaForUtility(shared, "pelco-i")).toBe(true);
    const alecoArea = {
      pcode: "0500501000",
      labels: { primary: "Bacacay" },
      utilityId: "aleco",
    };
    expect(isAreaForUtility(alecoArea, "aleco")).toBe(true);
    expect(isAreaForUtility(alecoArea, "beneco")).toBe(false);
  });

  it("preferredUtilityForArea keeps a serving selection, else picks the first", () => {
    expect(preferredUtilityForArea(gambang)).toBe("beneco");
    expect(preferredUtilityForArea(gambang, "beneco")).toBe("beneco");
    expect(preferredUtilityForArea(gambang, "aleco")).toBe("beneco");
    const shared = { pcode: "0305405000", labels: { primary: "San Simon" } };
    expect(preferredUtilityForArea(shared)).toBe("meralco");
    expect(preferredUtilityForArea(shared, "pelco-i")).toBe("pelco-i");
    expect(preferredUtilityForArea(shared, "beneco")).toBe("meralco");
    const fallbackArea = {
      pcode: "1600101000",
      labels: { primary: "Nowhere" },
      utilityId: "aleco",
    };
    expect(preferredUtilityForArea(fallbackArea)).toBe("aleco");
    expect(preferredUtilityForArea(fallbackArea, "beneco")).toBe("aleco");
    const noUtility = { pcode: "1600101000", labels: { primary: "Nowhere" } };
    expect(preferredUtilityForArea(noUtility)).toBeUndefined();
    expect(preferredUtilityForArea(noUtility, "beneco")).toBe("beneco");
  });

  it("treats an inactive fallback utility as unavailable", async () => {
    vi.resetModules();
    vi.doMock("#/outages/utilities.ts", () => ({
      getUtility: (id: string) =>
        id === "dormant" ? { id, active: false } : undefined,
      listActiveUtilities: () => [],
    }));
    const mod = await import("./home-area.ts");
    expect(mod.servingUtilityIds("not-a-pcode", "dormant")).toEqual([]);
    expect(mod.servingUtilityIds("not-a-pcode", "beneco")).toEqual([]);
    vi.doUnmock("#/outages/utilities.ts");
    vi.resetModules();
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
      { pcode: "140110000", labels: { primary: "Invalid" } },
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

  it("accepts a province pin and rejects an invalid pcode", () => {
    const cebu = { pcode: "0702200000", labels: { primary: "Cebu" } };
    expect(parsePinnedAreas(JSON.stringify([cebu]))).toEqual([cebu]);
    expect(pinArea(cebu)).toBe("added");
    expect(readPinnedAreas()).toEqual([cebu]);
    expect(pinArea({ pcode: "140110000", labels: { primary: "Nope" } })).toBe(
      "failed",
    );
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
