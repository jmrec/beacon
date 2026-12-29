import { describe, expect, it } from "vitest";
import {
  areaLevelOfPsgc,
  isPsgc,
  normalizeLegacyPcode,
  pcodeAtLevel,
  provinceTilePcodes,
  psgcToTileId,
  tileIdToPsgc,
  tilePsgcFor,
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

  it("normalizes Sulu codes to the Region IX tile prefix", () => {
    expect(tilePsgcFor("1906600000")).toBe("0906600000");
    expect(tilePsgcFor("1906612000")).toBe("0906612000");
    expect(tilePsgcFor("1401100000")).toBe("1401100000");
    expect(tilePsgcFor("not-a-pcode")).toBe("not-a-pcode");
  });

  it("maps NCR cities and Pateros to their district adm2 codes", () => {
    expect(provinceTilePcodes("1380600000")).toEqual(["1303900000"]);
    for (const code of [
      "1380500000",
      "1380700000",
      "1381200000",
      "1381300000",
      "1381400000",
    ]) {
      expect(provinceTilePcodes(code)).toEqual(["1307400000"]);
    }
    for (const code of [
      "1380100000",
      "1380400000",
      "1380900000",
      "1381600000",
    ]) {
      expect(provinceTilePcodes(code)).toEqual(["1307500000"]);
    }
    for (const code of [
      "1380200000",
      "1380300000",
      "1380800000",
      "1381000000",
      "1381100000",
      "1381500000",
      "1381701000",
    ]) {
      expect(provinceTilePcodes(code)).toEqual(["1307600000"]);
    }
  });

  it("returns parent and HUC polygons for highly urbanized cities", () => {
    expect(provinceTilePcodes("1430300000")).toEqual([
      "1401100000",
      "1430300000",
    ]);
    expect(provinceTilePcodes("0730600000")).toEqual([
      "0702200000",
      "0730600000",
    ]);
  });

  it("returns tile province codes for Sulu and regular municipalities", () => {
    expect(provinceTilePcodes("1906601000")).toEqual(["0906600000"]);
    expect(provinceTilePcodes("1401103000")).toEqual(["1401100000"]);
    expect(provinceTilePcodes("1401101001")).toEqual(["1401100000"]);
    expect(provinceTilePcodes("bad")).toEqual([]);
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
