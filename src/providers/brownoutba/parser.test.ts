import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBrownoutbaHtml } from "./parser.ts";

const fixture = readFileSync(
  new URL("./fixtures/advisories.html", import.meta.url),
  "utf8",
);

const NOW = new Date("2026-12-28T00:00:00Z");

function parse(
  providerSlug: string,
  options: { utilityId?: string; now?: Date } = {},
) {
  return parseBrownoutbaHtml(fixture, {
    providerSlug,
    utilityId: options.utilityId ?? providerSlug,
    now: options.now ?? NOW,
  });
}

describe("parseBrownoutbaHtml", () => {
  it("parses ALECO advisories with municipality, barangays, PHT times and reason", () => {
    const advisories = parse("aleco");
    expect(advisories).toHaveLength(3);

    expect(advisories[0]).toMatchObject({
      kind: "scheduled",
      state: "scheduled",
      utilityId: "aleco",
      feederRaw: "",
      feeder: null,
      consumers: null,
      timesConsistent: true,
      area: expect.stringMatching(
        /^Daraga: Alobo, Anislag, Balinad, Bañag, Bascaran/,
      ),
      reason: "maintenance",
    });
    expect(advisories[0].startsAt?.toISOString()).toBe(
      "2026-12-28T22:00:00.000Z",
    );
    expect(advisories[0].endsAt?.toISOString()).toBe(
      "2026-12-29T10:00:00.000Z",
    );
    expect(advisories[1].area).toBe("Camalig: Magogon");
    expect(advisories[2].area).toBe("Santo Domingo");
    expect(advisories[2].startsAt?.toISOString()).toBe(
      "2026-12-29T16:00:00.000Z",
    );
    expect(advisories[2].endsAt?.toISOString()).toBe(
      "2026-12-29T18:00:00.000Z",
    );
  });

  it("parses VECO advisories and their long reason text", () => {
    const advisories = parse("veco");
    expect(advisories).toHaveLength(3);
    expect(advisories.map((a) => a.area)).toEqual([
      "Cebu: Ermita",
      "Cebu: Pangdan",
      "Cebu: Tunghaan",
    ]);
    expect(advisories[0]).toMatchObject({
      utilityId: "veco",
      reason: expect.stringMatching(
        /^To improve the reliability of the distribution system serving Brgy\. Ermita/,
      ),
    });
    expect(advisories[0].startsAt?.toISOString()).toBe(
      "2026-12-28T22:00:00.000Z",
    );
    expect(advisories[0].endsAt?.toISOString()).toBe(
      "2026-12-29T04:00:00.000Z",
    );
  });

  it("resolves December dates to the previous year when now is in January", () => {
    const advisories = parse("aleco", {
      now: new Date("2027-01-05T00:00:00Z"),
    });
    expect(advisories[0].startsAt?.toISOString()).toBe(
      "2026-12-28T22:00:00.000Z",
    );
    expect(advisories[0].endsAt?.toISOString()).toBe(
      "2026-12-29T10:00:00.000Z",
    );
  });

  it("handles a window that crosses from December into January", () => {
    const html = fixture.replace(
      "Dec 29, 06:00 AM<!-- --> – Dec 29, 06:00 PM",
      "Dec 31, 10:00 PM<!-- --> – Jan 1, 04:00 AM",
    );
    const [advisory] = parseBrownoutbaHtml(html, {
      providerSlug: "aleco",
      utilityId: "aleco",
      now: new Date("2027-01-01T00:00:00Z"),
    });
    expect(advisory.startsAt?.toISOString()).toBe("2026-12-31T14:00:00.000Z");
    expect(advisory.endsAt?.toISOString()).toBe("2026-12-31T20:00:00.000Z");
  });

  it.each([
    "Feb 30, 06:00 AM<!-- --> – Feb 30, 06:00 PM",
    "Dec 29, 25:99 AM<!-- --> – Dec 29, 06:00 PM",
  ])("marks malformed date window %s as inconsistent", (window) => {
    const html = fixture.replace(
      "Dec 29, 06:00 AM<!-- --> – Dec 29, 06:00 PM",
      window,
    );
    const [advisory] = parseBrownoutbaHtml(html, {
      providerSlug: "aleco",
      utilityId: "aleco",
      now: NOW,
    });
    expect(advisory).toMatchObject({
      startsAt: null,
      endsAt: null,
      timesConsistent: false,
    });
  });

  it("assigns deterministic positive 31-bit ids", () => {
    const first = parse("aleco");
    const second = parse("aleco");
    expect(first.map((a) => a.id)).toEqual(second.map((a) => a.id));
    expect(new Set(first.map((a) => a.id)).size).toBe(first.length);
    for (const advisory of first) {
      expect(Number.isInteger(advisory.id)).toBe(true);
      expect(advisory.id).toBeGreaterThan(0);
      expect(advisory.id).toBeLessThanOrEqual(0x7fffffff);
    }
    const other = parse("aleco", { utilityId: "different" });
    expect(other.map((a) => a.id)).not.toEqual(first.map((a) => a.id));
  });

  it("returns an empty array for an unknown provider slug", () => {
    expect(parse("unknown-provider")).toEqual([]);
  });
});
