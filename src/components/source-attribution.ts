import type { UtilityConfig } from "../outages/utilities.ts";

export const BROWNOUTBA_HOME_URL = "https://brownoutba.com/";
export const BROWNOUTBA_ADVISORIES_URL = "https://brownoutba.com/advisories";
export const BENECO_HOME_URL = "https://www.beneco.com.ph";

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
