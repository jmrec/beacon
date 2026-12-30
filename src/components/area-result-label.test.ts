import { describe, expect, it } from "vitest";
import { areaContextLabel, areaKindLabel } from "./area-result-label.ts";

const province = {
  level: "province" as const,
  labels: { primary: "Benguet" },
};
const city = {
  level: "city" as const,
  labels: { primary: "Baguio City", secondary: "Benguet" },
};
const municipality = {
  level: "city" as const,
  labels: { primary: "La Trinidad", secondary: "Benguet" },
};
const barangay = {
  level: "barangay" as const,
  labels: {
    primary: "Gambang",
    secondary: "La Trinidad",
    tertiary: "Benguet",
  },
};

describe("areaKindLabel", () => {
  it("names provinces, cities, municipalities, and barangays", () => {
    expect(areaKindLabel(province)).toBe("Province");
    expect(areaKindLabel(city)).toBe("City");
    expect(areaKindLabel(municipality)).toBe("Municipality");
    expect(areaKindLabel(barangay)).toBe("Barangay");
  });
});

describe("areaContextLabel", () => {
  it("shows the province for cities", () => {
    expect(areaContextLabel(city)).toBe("Benguet");
    expect(areaContextLabel(municipality)).toBe("Benguet");
  });

  it("shows the city and province for barangays", () => {
    expect(areaContextLabel(barangay)).toBe("La Trinidad, Benguet");
  });

  it("omits missing parent labels", () => {
    expect(
      areaContextLabel({
        level: "barangay",
        labels: { primary: "Gambang", secondary: "La Trinidad" },
      }),
    ).toBe("La Trinidad");
    expect(
      areaContextLabel({
        level: "barangay",
        labels: { primary: "Gambang", tertiary: "Benguet" },
      }),
    ).toBe("Benguet");
    expect(
      areaContextLabel({ level: "city", labels: { primary: "Baguio City" } }),
    ).toBe("");
    expect(areaContextLabel(province)).toBe("");
  });
});
