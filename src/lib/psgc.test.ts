import { describe, expect, it } from "vitest";
import {
  areaLevelOfPsgc,
  isPsgc,
  normalizeLegacyPcode,
  pcodeAtLevel,
  psgcToTileId,
  tileIdToPsgc,
} from "./psgc.ts";

describe("PSGC helpers", () => {
  it("accepts only 10-digit codes", () => {
    expect(isPsgc("1401101001")).toBe(true);
    expect(isPsgc("140110100")).toBe(false);
    expect(isPsgc("PH1401101001")).toBe(false);
  });

  it("reads the area level from the code shape", () => {
    expect(areaLevelOfPsgc("1401101001")).toBe("barangay");
    expect(areaLevelOfPsgc("1430300002")).toBe("barangay");
    expect(areaLevelOfPsgc("1401101000")).toBe("city");
    expect(areaLevelOfPsgc("1430300000")).toBe("city");
    expect(areaLevelOfPsgc("1380100000")).toBe("city");
    expect(areaLevelOfPsgc("1401100000")).toBe("province");
    expect(areaLevelOfPsgc("PH1401101001")).toBeNull();
  });

  it("normalizes legacy PH14 pcodes, including Baguio's HUC code", () => {
    expect(normalizeLegacyPcode(undefined)).toBeUndefined();
    expect(normalizeLegacyPcode("1401101001")).toBe("1401101001");
    expect(normalizeLegacyPcode("PH14011")).toBe("1401100000");
    expect(normalizeLegacyPcode("PH1401102")).toBe("1430300000");
    expect(normalizeLegacyPcode("PH1401102002")).toBe("1430300002");
    expect(normalizeLegacyPcode("PH1401103")).toBe("1401103000");
    expect(normalizeLegacyPcode("PH1401103001")).toBe("1401103001");
    expect(normalizeLegacyPcode("not-a-pcode")).toBe("not-a-pcode");
  });

  it("derives the pcode at each level", () => {
    expect(pcodeAtLevel("1401101001", "barangay")).toBe("1401101001");
    expect(pcodeAtLevel("1401101000", "barangay")).toBeUndefined();
    expect(pcodeAtLevel("1401101001", "city")).toBe("1401101000");
    expect(pcodeAtLevel("1401100000", "city")).toBeUndefined();
    expect(pcodeAtLevel("PH1401102002", "city")).toBe("1430300000");
    expect(pcodeAtLevel("1430300002", "province")).toBe("1401100000");
    expect(pcodeAtLevel("1430300000", "province")).toBe("1401100000");
    expect(pcodeAtLevel("PH1401102002", "province")).toBe("1401100000");
    expect(pcodeAtLevel("1401103001", "province")).toBe("1401100000");
    expect(pcodeAtLevel("0730600028", "city")).toBe("0730600000");
    expect(pcodeAtLevel("0730600000", "city")).toBe("0730600000");
    expect(pcodeAtLevel("0730600000", "province")).toBe("0702200000");
    expect(pcodeAtLevel("0730600028", "province")).toBe("0702200000");
    expect(pcodeAtLevel("0731300001", "city")).toBe("0731300000");
    expect(pcodeAtLevel("0731300000", "city")).toBe("0731300000");
    expect(pcodeAtLevel("0731300000", "province")).toBe("0702200000");
    expect(pcodeAtLevel("bad", "barangay")).toBeUndefined();
  });

  it("converts between PSGC strings and numeric tile ids", () => {
    expect(psgcToTileId("1401101001")).toBe(1401101001);
    expect(tileIdToPsgc(1401101001)).toBe("1401101001");
    expect(tileIdToPsgc("1401101001")).toBe("1401101001");
    expect(tileIdToPsgc(100)).toBe("0000000100");
    expect(tileIdToPsgc(123.9)).toBe("0000000123");
    expect(tileIdToPsgc("abc")).toBe("abc");
    expect(tileIdToPsgc(undefined)).toBe("");
    expect(tileIdToPsgc(null)).toBe("");
  });
});
