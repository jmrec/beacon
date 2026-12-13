import { describe, expect, it } from "vitest";
import {
  cookieValue,
  DEFAULT_START_PAGE,
  parseStartPage,
  startPath,
} from "./start-page.ts";

describe("parseStartPage", () => {
  it("accepts a known page", () => {
    expect(parseStartPage("uptime")).toBe("uptime");
  });

  it("falls back to the summary for anything else", () => {
    expect(parseStartPage(undefined)).toBe(DEFAULT_START_PAGE);
    expect(parseStartPage("")).toBe("summary");
    expect(parseStartPage("/admin")).toBe("summary");
  });
});

describe("startPath", () => {
  it("maps a page to its route", () => {
    expect(startPath("map")).toBe("/map");
    expect(startPath("summary")).toBe("/summary");
  });
});

describe("cookieValue", () => {
  it("reads one cookie from a header", () => {
    expect(
      cookieValue("theme=dark; beacon-start=map; x=1", "beacon-start"),
    ).toBe("map");
  });

  it("is undefined when the cookie is missing", () => {
    expect(cookieValue("theme=dark", "beacon-start")).toBeUndefined();
    expect(cookieValue("", "beacon-start")).toBeUndefined();
  });
});
