import { describe, expect, it } from "vitest";
import type { UtilityConfig } from "../outages/utilities.ts";
import {
  BENECO_FACEBOOK_URL,
  BROWNOUTBA_HOME_URL,
  brownoutbaUrlFor,
  isBrownoutbaUtility,
  lateFeedFacebookUrl,
} from "./source-attribution.ts";

const beneco: UtilityConfig = {
  id: "beneco",
  name: "Benguet Electric Cooperative",
  shortName: "BENECO",
  sourceType: "beneco-adms",
  municipalities: ["1401101000"],
  capabilities: { feeders: true, unscheduled: true },
  schedule: "*/5 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

const aleco: UtilityConfig = {
  id: "aleco",
  name: "Albay Electric Cooperative",
  shortName: "ALECO",
  sourceType: "brownoutba",
  providerSlug: "aleco",
  municipalities: ["0500501000"],
  capabilities: { feeders: false, unscheduled: true },
  schedule: "*/15 * * * *",
  active: true,
  provenance: { source: "test", verifiedAt: "2026-01-01" },
};

describe("source-attribution", () => {
  it("identifies brownoutba utilities", () => {
    expect(isBrownoutbaUtility(aleco)).toBe(true);
    expect(isBrownoutbaUtility(beneco)).toBe(false);
    expect(isBrownoutbaUtility(undefined)).toBe(false);
  });

  it("links to the utility page on brownoutba.com when providerSlug is present", () => {
    expect(brownoutbaUrlFor(aleco)).toBe(
      "https://brownoutba.com/utility/aleco",
    );
  });

  it("falls back to the brownoutba.com home page otherwise", () => {
    expect(brownoutbaUrlFor(beneco)).toBe(BROWNOUTBA_HOME_URL);
    expect(brownoutbaUrlFor(undefined)).toBe(BROWNOUTBA_HOME_URL);
    expect(brownoutbaUrlFor({ ...aleco, providerSlug: undefined })).toBe(
      BROWNOUTBA_HOME_URL,
    );
  });
});

describe("lateFeedFacebookUrl", () => {
  it("points only BENECO areas to its Facebook page", () => {
    expect(lateFeedFacebookUrl(beneco)).toBe(BENECO_FACEBOOK_URL);
    expect(lateFeedFacebookUrl(aleco)).toBeNull();
    expect(lateFeedFacebookUrl(undefined)).toBeNull();
  });
});
