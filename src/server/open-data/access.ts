import {
  listActiveUtilities,
  type UtilityConfig,
} from "../../outages/utilities.ts";
import { ApiError } from "./errors.ts";

/**
 * Source types whose outage history Beacon shares. Closed by default: new
 * source types are left out until the owner decides. brownoutba.com stays out
 * until it gives permission.
 */
const HISTORY_SOURCE_TYPES: readonly string[] = ["beneco-adms"];

export function historyAllowedFor(sourceType: string): boolean {
  return HISTORY_SOURCE_TYPES.includes(sourceType);
}

export function historyAvailable(utilityId: string): boolean {
  const utility = listActiveUtilities().find((u) => u.id === utilityId);
  return utility !== undefined && historyAllowedFor(utility.sourceType);
}

/** Every history, CSV and analytics query starts here, so no caller can skip the rule. */
export function requireHistory(utilityId: string): UtilityConfig {
  const utility = listActiveUtilities().find((u) => u.id === utilityId);
  if (!utility) {
    throw new ApiError(
      400,
      "INVALID_UTILITY",
      "utility must be an active utility id",
    );
  }
  if (!historyAllowedFor(utility.sourceType)) {
    throw new ApiError(
      403,
      "HISTORY_NOT_AVAILABLE",
      `Beacon shares outage history, CSV and analytics only for BENECO for now. Recent outages (/outages) and uptime (/uptime) are still available for ${utility.shortName}.`,
    );
  }
  return utility;
}
