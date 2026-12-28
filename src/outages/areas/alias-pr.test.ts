import { describe, expect, it } from "vitest";
import { buildAliasSuggestionUrl } from "./alias-pr.ts";

function parse(url: string) {
  const parsed = new URL(url);
  return {
    origin: `${parsed.origin}${parsed.pathname}`,
    labels: parsed.searchParams.get("labels"),
    title: parsed.searchParams.get("title"),
    body: parsed.searchParams.get("body") ?? "",
  };
}

describe("buildAliasSuggestionUrl", () => {
  it("encodes the issue parameters safely", () => {
    const url = buildAliasSuggestionUrl({
      area: 'Brgy. "Upper" & Lower? #1',
      mentions: ["Pinsao Proper & Friends", "50% off"],
      feeder: "FEEDER_03",
    });
    const href = new URL(url);
    expect(href.origin + href.pathname).toBe(
      "https://github.com/jmrec/beacon/issues/new",
    );
    expect(parse(url).labels).toBe("alias");
    expect(parse(url).title).toBe("Add alias: Pinsao Proper & Friends");
    expect(parse(url).body).toContain('Brgy. "Upper" & Lower? #1');
    expect(parse(url).body).toContain("Pinsao Proper & Friends");
    expect(parse(url).body).toContain("50% off");
    expect(url).not.toContain(" ");
  });

  it("includes the notice, feeder, mentions, JSON template and edit link", () => {
    const url = buildAliasSuggestionUrl({
      area: "Baguio City: Asin, Zzyzx Heights",
      mentions: ["Zzyzx Heights", "Asin"],
      feeder: "FEEDER_03",
    });
    const { title, body } = parse(url);
    expect(title).toBe("Add alias: Zzyzx Heights");
    expect(body).toContain("Notice: Baguio City: Asin, Zzyzx Heights");
    expect(body).toContain("Feeder: FEEDER_03");
    expect(body).toContain("- Zzyzx Heights");
    expect(body).toContain("- Asin");
    expect(body).toContain("src/outages/areas/aliases.json");
    expect(body).toContain('"<municipality>|Zzyzx Heights": "<pcode>"');
    expect(body).toContain('"<municipality>|Asin": "<pcode>"');
    expect(body).toContain(
      "https://github.com/jmrec/beacon/edit/main/src/outages/areas/aliases.json",
    );
  });

  it("falls back to a truncated area when there are no mentions", () => {
    const area = `  ${"A".repeat(100)}  `;
    const url = buildAliasSuggestionUrl({ area, mentions: [] });
    const { title, body } = parse(url);
    expect(title).toBe(`Add alias: ${"A".repeat(59)}…`);
    expect(body).not.toContain("Feeder:");
    expect(body).toContain('"<municipality>|<mention>": "<pcode>"');
  });

  it("omits an absent, null or blank feeder", () => {
    for (const feeder of [undefined, null, "  "]) {
      const url = buildAliasSuggestionUrl({
        area: "Asin",
        mentions: ["Asin"],
        feeder,
      });
      expect(parse(url).body).not.toContain("Feeder:");
    }
  });

  it("deduplicates mentions and trims them", () => {
    const url = buildAliasSuggestionUrl({
      area: "Baguio City",
      mentions: ["Asin", " Asin ", "Zzyzx Heights", "Asin"],
    });
    const { body } = parse(url);
    expect(body.match(/- Asin/g)).toHaveLength(1);
    expect(body.match(/Asin/g)).toHaveLength(2);
    expect(body).toContain("- Zzyzx Heights");
  });

  it("uses a custom repository URL for the issue and edit link", () => {
    const url = buildAliasSuggestionUrl({
      area: "Asin",
      mentions: ["Asin"],
      repoUrl: "https://github.com/example/fork/",
    });
    expect(url.startsWith("https://github.com/example/fork/issues/new?")).toBe(
      true,
    );
    expect(parse(url).body).toContain(
      "https://github.com/example/fork/edit/main/src/outages/areas/aliases.json",
    );
  });
});
