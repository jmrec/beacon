import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advisoryContentKey } from "../../outages/advisory/dedupe.ts";
import { BrownoutbaPageError, parseBrownoutbaHtml } from "./parser.ts";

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

  it("does not interpolate the provider slug into a CSS selector", () => {
    expect(parse("aleco, #provider-veco")).toEqual([]);
    expect(parse('aleco"')).toEqual([]);
  });

  it("truncates reason and area text to 4000 characters", () => {
    const long = "x".repeat(10_000);
    const html = fixture.replace(">maintenance<", `>${long}<`);
    const [advisory] = parseBrownoutbaHtml(html, {
      providerSlug: "aleco",
      utilityId: "aleco",
      now: NOW,
    });
    expect(advisory.reason).toHaveLength(4000);
    expect(advisory.reason).toBe(long.slice(0, 4000));
  });

  it("caps parsed cards at 200", () => {
    const cards = Array.from(
      { length: 250 },
      () =>
        `<div><p>Daraga</p><div class="mt-3 space-y-2"><span>Dec 29, 06:00 AM - Dec 29, 06:00 PM</span><span>maintenance</span></div></div>`,
    ).join("");
    const html = `<section id="provider-aleco"><div class="mt-3 space-y-3">${cards}</div></section>`;
    const advisories = parseBrownoutbaHtml(html, {
      providerSlug: "aleco",
      utilityId: "aleco",
      now: NOW,
    });
    expect(advisories).toHaveLength(200);
  });

  describe("Next.js flight payload (homepage)", () => {
    const buildHomeHtml = (payload: Record<string, unknown>) => {
      const escaped = JSON.stringify(JSON.stringify(payload));
      return `<html><body><script>self.__next_f.push([1,${escaped}])</script></body></html>`;
    };

    it("parses both unscheduled outages and scheduled utilityAdvisories for the same utility", () => {
      const html = buildHomeHtml({
        outages: [
          {
            id: "220caffb-d291-4c80-8ef4-d33f852cf53f",
            type: "ongoing",
            startTime: "2026-12-30T11:36:56.000Z",
            endTime: "2026-12-30T15:36:56.000Z",
            reason: "fault",
            source: "ZANECO",
            provider: "ZANECO",
            barangay: "Poblacion",
            city: "Sibutad",
          },
          {
            id: "open-end-outage",
            type: "ongoing",
            startTime: "2026-12-30T12:00:00.000Z",
            endTime: null,
            reason: "line trip",
            provider: "ZANECO",
            barangay: "Tapican",
            city: "Liloy",
          },
          {
            id: "restored-outage",
            type: "restored",
            startTime: "2026-12-30T08:00:00.000Z",
            endTime: "2026-12-30T09:30:00.000Z",
            reason: "transformer repair",
            provider: "ZANECO",
            city: "Dipolog",
          },
        ],
        utilityAdvisories: [
          {
            id: "ad8734b8-fe1c-4e0e-ab57-f9151e0e45c5",
            source: "ZANECO",
            city: "Liloy",
            barangays: ["Tapican", "Baybay (Pob.)"],
            startTime: "2026-12-31T01:00:00.000Z",
            endTime: "2026-12-31T04:00:00.000Z",
            affectedAreas: "ADVISORY [with brackets] and ] unmatched bracket",
            reason: "maintenance",
          },
          {
            id: "dagupan-1",
            source: "Dagupan Electric",
            city: "Santa Barbara",
            barangays: ["Balingueo"],
            startTime: "2026-01-04T01:00:00.000Z",
            endTime: "2026-01-04T08:00:00.000Z",
            reason: "maintenance",
          },
        ],
        meralcoAdvisories: [
          {
            id: "meralco-1",
            city: "Quezon City",
            barangays: ["Bagong Silangan"],
            startTime: "2026-12-31T00:00:00.000Z",
            endTime: "2026-12-31T05:00:00.000Z",
            reason: "line reconstruction",
          },
        ],
      });

      const zaneco = parseBrownoutbaHtml(html, {
        providerSlug: "zaneco",
        utilityId: "zaneco",
        now: NOW,
      });
      expect(zaneco).toHaveLength(4);
      expect(zaneco[0]).toMatchObject({
        kind: "unscheduled",
        state: "ongoing",
        utilityId: "zaneco",
        area: "Sibutad: Poblacion",
        reason: "fault",
        timesConsistent: true,
      });
      expect(zaneco[0].startsAt?.toISOString()).toBe(
        "2026-12-30T11:36:56.000Z",
      );
      expect(zaneco[0].endsAt?.toISOString()).toBe("2026-12-30T15:36:56.000Z");

      expect(zaneco[1]).toMatchObject({
        kind: "unscheduled",
        state: "ongoing",
        area: "Liloy: Tapican",
        endsAt: null,
        timesConsistent: true,
      });

      expect(zaneco[2]).toMatchObject({
        kind: "unscheduled",
        state: "restored",
        area: "Dipolog",
        reason: "transformer repair",
        timesConsistent: true,
      });

      expect(zaneco[3]).toMatchObject({
        kind: "scheduled",
        state: "scheduled",
        area: "Liloy: Tapican, Baybay (Pob.)",
        reason: "maintenance",
        timesConsistent: true,
      });

      const dagupan = parseBrownoutbaHtml(html, {
        providerSlug: "dagupan-electric",
        utilityId: "dagupan-electric",
        now: NOW,
      });
      expect(dagupan).toHaveLength(1);
      expect(dagupan[0]).toMatchObject({
        kind: "scheduled",
        area: "Santa Barbara: Balingueo",
      });

      const meralco = parseBrownoutbaHtml(html, {
        providerSlug: "meralco",
        utilityId: "meralco",
        now: NOW,
      });
      expect(meralco).toHaveLength(1);
      expect(meralco[0]).toMatchObject({
        kind: "scheduled",
        area: "Quezon City: Bagong Silangan",
        reason: "line reconstruction",
      });
    });

    const row = {
      id: "a",
      type: "ongoing",
      startTime: "2026-12-30T11:00:00.000Z",
      endTime: null,
      provider: "ZANECO",
      city: "Dipolog",
    };
    const empty = {
      outages: [],
      utilityAdvisories: [],
      meralcoAdvisories: [],
    };
    const parseHome = (html: string, slug = "zaneco") =>
      parseBrownoutbaHtml(html, {
        providerSlug: slug,
        utilityId: slug,
        now: NOW,
      });

    it("accepts a page whose lists are all empty", () => {
      expect(parseHome(buildHomeHtml(empty))).toEqual([]);
      expect(parseHome(buildHomeHtml(empty), "meralco")).toEqual([]);
    });

    it.each([
      ["a maintenance page", "<html><body>Down for maintenance</body></html>"],
      ["an empty body", ""],
      ["an unrelated payload", buildHomeHtml({ error: "oops" })],
      [
        "a missing outages list",
        buildHomeHtml({ ...empty, outages: undefined, incidents: [row] }),
      ],
      [
        "a missing utilityAdvisories list",
        buildHomeHtml({ ...empty, utilityAdvisories: undefined }),
      ],
      [
        "renamed place fields",
        buildHomeHtml({
          ...empty,
          outages: [{ ...row, city: undefined, town: "Dipolog" }],
        }),
      ],
      [
        "a renamed provider field",
        buildHomeHtml({
          ...empty,
          outages: [{ ...row, provider: undefined, utility: "ZANECO" }],
        }),
      ],
      [
        "a renamed start field",
        buildHomeHtml({
          ...empty,
          outages: [{ ...row, startTime: undefined, startsAt: row.startTime }],
        }),
      ],
    ])("rejects %s instead of reporting no outages", (_label, html) => {
      expect(() => parseHome(html)).toThrow(BrownoutbaPageError);
    });

    it("needs meralcoAdvisories only for Meralco", () => {
      const html = buildHomeHtml({ ...empty, meralcoAdvisories: undefined });
      expect(parseHome(html)).toEqual([]);
      expect(() => parseHome(html, "meralco")).toThrow(BrownoutbaPageError);
    });

    it("keeps readable rows when another row is malformed", () => {
      const html = buildHomeHtml({ ...empty, outages: [{ id: "bad" }, row] });
      expect(parseHome(html)).toHaveLength(1);
    });

    it("handles escaped quotes and brackets inside strings without truncating JSON", () => {
      const html = buildHomeHtml({
        outages: [
          {
            id: "quote-test",
            type: "ongoing",
            startTime: "2026-12-30T11:00:00.000Z",
            endTime: null,
            reason: 'Emergency "line" repair [Phase 1]',
            provider: "ZANECO",
            city: "Dipolog",
            barangay: "Central",
          },
        ],
        utilityAdvisories: [],
        meralcoAdvisories: [],
      });
      const [outage] = parseBrownoutbaHtml(html, {
        providerSlug: "zaneco",
        utilityId: "zaneco",
        now: NOW,
      });
      expect(outage).toMatchObject({
        kind: "unscheduled",
        state: "ongoing",
        reason: 'Emergency "line" repair [Phase 1]',
      });
    });

    it("gives a legacy HTML card and the flight payload the same content key", () => {
      const htmlCard = `<section id="provider-guimelco"><div class="mt-3 space-y-3">
        <div>
          <p>Nueva Valencia</p>
          <div class="mt-3 space-y-2">
            <span>Jan 6, 08:30 AM - Jan 6, 03:00 PM</span>
            <span>maintenance</span>
          </div>
        </div>
      </div></section>`;
      const flightHtml = buildHomeHtml({
        outages: [],
        utilityAdvisories: [
          {
            id: "guimelco-flight-1",
            source: "GUIMELCO",
            city: "Nueva Valencia",
            startTime: "2027-01-06T00:30:00.000Z",
            endTime: "2027-01-06T07:00:00.000Z",
            reason: "maintenance",
          },
        ],
        meralcoAdvisories: [],
      });

      const [legacy] = parseBrownoutbaHtml(htmlCard, {
        providerSlug: "guimelco",
        utilityId: "guimelco",
        now: NOW,
      });
      const [current] = parseBrownoutbaHtml(flightHtml, {
        providerSlug: "guimelco",
        utilityId: "guimelco",
        now: NOW,
      });

      // The old parser used the same card extraction for area, reason and time;
      // only its id seed differed from the flight payload's id seed.
      expect(legacy.id).not.toBe(current.id);
      expect(legacy).toMatchObject({
        kind: "scheduled",
        state: "scheduled",
        area: "Nueva Valencia",
        reason: "maintenance",
      });
      expect([
        legacy.startsAt?.toISOString(),
        legacy.endsAt?.toISOString(),
      ]).toEqual(["2027-01-06T00:30:00.000Z", "2027-01-06T07:00:00.000Z"]);
      expect(advisoryContentKey(legacy)).toBe(advisoryContentKey(current));
    });
  });
});

describe("BENECO homepage fixture", () => {
  const benecoFixture = readFileSync(
    new URL("./fixtures/beneco.html", import.meta.url),
    "utf8",
  );
  const benecoNow = new Date("2027-01-01T00:00:00Z");

  it("parses BENECO scheduled and unscheduled records scoped to its utility ID", () => {
    const advisories = parseBrownoutbaHtml(benecoFixture, {
      providerSlug: "beneco",
      utilityId: "beneco",
      now: benecoNow,
    });

    expect(advisories).toHaveLength(4);
    expect(
      advisories.every((advisory) => advisory.utilityId === "beneco"),
    ).toBe(true);
    expect(advisories.map((advisory) => advisory.kind)).toEqual([
      "unscheduled",
      "unscheduled",
      "scheduled",
      "scheduled",
    ]);
    expect(advisories[0]).toMatchObject({
      kind: "unscheduled",
      state: "ongoing",
      area: "Baguio City: Asin Road",
      reason: "line trip",
      endsAt: null,
      timesConsistent: true,
    });
    expect(advisories[1]).toMatchObject({
      kind: "unscheduled",
      state: "restored",
      area: "La Trinidad: Poblacion",
      reason: "transformer repair",
      timesConsistent: true,
    });
    expect(advisories[2]).toMatchObject({
      kind: "scheduled",
      state: "scheduled",
      area: "Itogon: Tinongdan",
      reason: "maintenance",
      timesConsistent: true,
    });
    expect(advisories[3]).toMatchObject({
      kind: "scheduled",
      state: "scheduled",
      area: "Tublay: Ambassador",
      reason: "maintenance",
      timesConsistent: true,
    });
    expect(advisories.map((advisory) => advisory.area)).not.toContain(
      "Santa Barbara: Poblacion Sur",
    );
  });

  it("filters the shared homepage fixture to other utilities", () => {
    const norsamelco = parseBrownoutbaHtml(benecoFixture, {
      providerSlug: "norsamelco",
      utilityId: "norsamelco",
      now: benecoNow,
    });
    expect(norsamelco).toHaveLength(2);
    expect(
      norsamelco.every((advisory) => advisory.utilityId === "norsamelco"),
    ).toBe(true);

    const dagupan = parseBrownoutbaHtml(benecoFixture, {
      providerSlug: "dagupan-electric",
      utilityId: "dagupan-electric",
      now: benecoNow,
    });
    expect(dagupan).toHaveLength(1);
    expect(dagupan[0]).toMatchObject({
      kind: "scheduled",
      utilityId: "dagupan-electric",
      area: "Santa Barbara: Poblacion Sur",
    });
  });
});
