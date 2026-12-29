import { describe, expect, it } from "vitest";
import { repairMojibake } from "./mojibake.ts";

describe("repairMojibake", () => {
  it("repairs common UTF-8 misdecoded as Latin-1", () => {
    expect(repairMojibake("City of BiÃ±an")).toBe("City of Biñan");
    expect(repairMojibake("City of Las PiÃ±as")).toBe("City of Las Piñas");
    expect(repairMojibake("BaÃ±ag")).toBe("Bañag");
    expect(repairMojibake("PeÃ±afrancia")).toBe("Peñafrancia");
    expect(repairMojibake("Santo NiÃ±o")).toBe("Santo Niño");
  });

  it("repairs uppercase Ñ from both Windows-1252 and Latin-1 0x91", () => {
    expect(repairMojibake("SANTO NIÃ\u2018O")).toBe("SANTO NIÑO");
    expect(repairMojibake("SANTO NIÃ\u0091O")).toBe("SANTO NIÑO");
  });

  it("leaves already-valid strings untouched", () => {
    expect(repairMojibake("City of Biñan")).toBe("City of Biñan");
    expect(repairMojibake("Baguio City")).toBe("Baguio City");
    expect(repairMojibake("Camalig — Ongoing · 2 areas")).toBe(
      "Camalig — Ongoing · 2 areas",
    );
  });

  it("only repairs mojibake runs in mixed strings", () => {
    expect(repairMojibake("PeÃ±afrancia — Ongoing · Biñan")).toBe(
      "Peñafrancia — Ongoing · Biñan",
    );
  });

  it("leaves valid accented text followed by punctuation untouched", () => {
    expect(repairMojibake("CAFÉ—Open")).toBe("CAFÉ—Open");
    expect(repairMojibake("café—…")).toBe("café—…");
    expect(repairMojibake("Biñan—Laguna")).toBe("Biñan—Laguna");
  });

  it("is idempotent", () => {
    expect(repairMojibake(repairMojibake("CafÃ©—…"))).toBe("Café—…");
    expect(repairMojibake(repairMojibake("City of BiÃ±an"))).toBe(
      "City of Biñan",
    );
  });

  it("repairs 3-byte mojibake sequences", () => {
    expect(repairMojibake("â€™")).toBe("’");
    expect(repairMojibake("â€“")).toBe("–");
    expect(repairMojibake("â‚±")).toBe("₱");
  });

  it("leaves invalid UTF-8 candidates untouched", () => {
    expect(repairMojibake("Ãx")).toBe("Ãx");
    expect(repairMojibake("à\u0080\u0080")).toBe("à\u0080\u0080");
    expect(repairMojibake("â€x")).toBe("â€x");
    expect(repairMojibake("â\u0080")).toBe("â\u0080");
  });
});
