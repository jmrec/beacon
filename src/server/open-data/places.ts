import type { AreaSearchService } from "../../outages/area-search.ts";
import { ApiError } from "./errors.ts";

export const PLACES_MAX_LIMIT = 20;

export interface Place {
  pcode: string;
  level: "province" | "city" | "barangay";
  name: string;
  /** Larger areas it sits in, nearest first, for example a barangay's city then province. */
  within: string[];
  /** Utilities that serve it. Every utility is listed: places hold no outage data. */
  utilityIds: string[];
}

export async function searchPlaces(
  input: { q: string; limit?: number },
  deps: { areaSearch: AreaSearchService },
): Promise<Place[]> {
  const q = input.q.trim();
  if (q.length < 2) {
    throw new ApiError(400, "INVALID_QUERY", "q must be at least 2 characters");
  }
  const found = await deps.areaSearch.search(
    q,
    Math.min(input.limit ?? 10, PLACES_MAX_LIMIT),
  );
  return found.map(({ pcode, level, labels, utilityIds }) => ({
    pcode,
    level,
    name: labels.primary,
    within: [labels.secondary, labels.tertiary].filter(
      (label): label is string => !!label,
    ),
    utilityIds,
  }));
}
