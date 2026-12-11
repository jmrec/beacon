import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  areaChoices,
  canBeHomeArea,
  findAreas,
  readHomeArea,
  saveHomeArea,
  shouldAskForHomeArea,
  skipHomeArea,
} from "./home-area.ts";

const gambang = { pcode: "PH1401104009", labels: { primary: "Gambang" } };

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
    expect(canBeHomeArea("PH1401104009")).toBe(true);
    expect(canBeHomeArea("PH1401104")).toBe(true);
    expect(canBeHomeArea("PH14011")).toBe(false);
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
      JSON.stringify({ pcode: "PH14011", labels: { primary: "Benguet" } }),
    );
    expect(readHomeArea()).toBeNull();
  });
});

describe("area chooser", () => {
  const choices = areaChoices([
    {
      name: "Gambang",
      benecoName: "Proper Bagtangan Gambang",
      municipality: "Bakun",
      pcode: "PH1401104009",
    },
    {
      name: "Poblacion",
      benecoName: "Poblacion",
      municipality: "Bakun",
      pcode: "PH1401104010",
    },
    { name: "Nowhere", benecoName: "Nowhere", municipality: "Bakun" },
  ]);

  it("offers each barangay with a pcode and its municipality once", () => {
    expect(choices.map((c) => [c.kind, c.pcode])).toEqual([
      ["municipality", "PH1401104"],
      ["barangay", "PH1401104009"],
      ["barangay", "PH1401104010"],
    ]);
  });

  it("finds by name, BENECO's name, or municipality, municipality first", () => {
    expect(findAreas(choices, "bak").map((c) => c.pcode)).toEqual([
      "PH1401104",
      "PH1401104009",
      "PH1401104010",
    ]);
    expect(findAreas(choices, "gambang")[0].pcode).toBe("PH1401104009");
    expect(findAreas(choices, "  ")).toEqual([]);
  });

  it("stops asking once skipped or chosen", () => {
    expect(shouldAskForHomeArea()).toBe(true);
    skipHomeArea();
    expect(shouldAskForHomeArea()).toBe(false);
  });
});
