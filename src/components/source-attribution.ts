import type { UtilityConfig } from "../outages/utilities.ts";

export const BROWNOUTBA_HOME_URL = "https://brownoutba.com/";
export const BROWNOUTBA_ADVISORIES_URL = "https://brownoutba.com/advisories";
export const BENECO_HOME_URL = "https://www.beneco.com.ph";
export const BENECO_FACEBOOK_URL = "https://www.facebook.com/benguetelectric";

/**
 * Where current outages appear first, for a utility whose feed lists them
 * late. BENECO's feed usually adds an outage only once power is restored.
 */
export function lateFeedFacebookUrl(
  utility: UtilityConfig | undefined,
): string | null {
  return utility?.sourceType === "beneco-adms" ? BENECO_FACEBOOK_URL : null;
}

export function isBrownoutbaUtility(
  utility: UtilityConfig | undefined,
): boolean {
  return utility?.sourceType === "brownoutba";
}

export function brownoutbaUrlFor(utility: UtilityConfig | undefined): string {
  if (utility?.sourceType === "brownoutba" && utility.providerSlug) {
    return `https://brownoutba.com/utility/${utility.providerSlug}`;
  }
  return BROWNOUTBA_HOME_URL;
}
