import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { normalizeLegacyPcode } from "../lib/psgc.ts";
import type { OutageAnalytics } from "./analytics.ts";
import { ANALYTICS_WINDOWS, type AnalyticsWindow } from "./analytics-window.ts";
import type { AreaSearchResult } from "./area-search.ts";
import type { UtilityGeoData } from "./geo-bundle.ts";
import {
  handleBarangayUptime,
  handleListUptimeBarangays,
  handleOutageAnalytics,
  handleOutageFeed,
  handleOutageOverlay,
  handleSearchAreas,
  handleUptime,
  handleUtilitiesOverview,
  resolveUtilityGeo,
} from "./outage-handlers.server.ts";
import {
  isValidDateString,
  type OutageQueryInput,
  type OutageWindowInput,
} from "./outage-range.ts";
import type { OutageFeed } from "./types.ts";
import type {
  BarangayUptime,
  UptimeBarangay,
  UptimeReport,
  UptimeWindow,
} from "./uptime.ts";
import {
  ALL_UTILITIES_ID,
  DEFAULT_UTILITY_ID,
  listActiveUtilities,
} from "./utilities.ts";
import type { UtilitiesOverview } from "./utilities-overview.ts";

export { toOutageQuery } from "./outage-range.ts";

const UPTIME_WINDOW_VALUES = [
  "24h",
  "7d",
  "30d",
  "90d",
] as const satisfies readonly UptimeWindow[];

// Missing or empty means "All utilities"; the internal sentinel is translated
// by the services back to an unscoped store query.
export const utilityIdInput = z
  .string()
  .optional()
  .transform((value) =>
    value === undefined || value === "" ? ALL_UTILITIES_ID : value,
  )
  .refine(
    (id) =>
      id === ALL_UTILITIES_ID || listActiveUtilities().some((u) => u.id === id),
    "Unknown or inactive utility",
  );

const rangeFields = {
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidDateString, "Invalid calendar date")
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidDateString, "Invalid calendar date")
    .optional(),
  range: z.literal("all").optional(),
  period: z.enum(["today", "this_week", "last_week"]).optional(),
};

export const queryInput = z.object({
  ...rangeFields,
  utilityId: utilityIdInput,
});

export const windowInput = z.object({
  window: z.enum(UPTIME_WINDOW_VALUES),
  utilityId: utilityIdInput,
});

export const getOutageOverlay = createServerFn({ method: "GET" })
  .validator((data: OutageQueryInput) => queryInput.parse(data))
  .handler(
    async ({ data }): Promise<AreaOverlayOutage[]> => handleOutageOverlay(data),
  );

export const getOutageFeed = createServerFn({ method: "GET" })
  .validator((data: OutageQueryInput) => queryInput.parse(data))
  .handler(async ({ data }): Promise<OutageFeed> => handleOutageFeed(data));

export const barangayWindowInput = windowInput.extend({
  pcode: z
    .string()
    .transform((v) => normalizeLegacyPcode(v) ?? v)
    .pipe(z.string().regex(/^\d{10}$/)),
});

export const listUptimeBarangaysInput = z.object({
  utilityId: utilityIdInput,
});

export function parseListUptimeBarangaysInput(data?: { utilityId?: string }): {
  utilityId: string;
} {
  return listUptimeBarangaysInput.parse(data ?? {});
}

export const listUptimeBarangays = createServerFn({ method: "GET" })
  .validator(parseListUptimeBarangaysInput)
  .handler(
    async ({ data }): Promise<UptimeBarangay[]> =>
      handleListUptimeBarangays(data),
  );

export const getBarangayUptime = createServerFn({ method: "GET" })
  .validator(
    (data: { window: UptimeWindow; pcode: string; utilityId?: string }) =>
      barangayWindowInput.parse(data),
  )
  .handler(
    async ({ data }): Promise<BarangayUptime | null> =>
      handleBarangayUptime(data),
  );

export const getUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow; utilityId?: string }) =>
    windowInput.parse(data),
  )
  .handler(async ({ data }): Promise<UptimeReport> => handleUptime(data));

export const analyticsInput = z.object({
  window: z.enum(ANALYTICS_WINDOWS),
  utilityId: utilityIdInput,
});

export const overviewInput = z.object(rangeFields);

export const getUtilitiesOverview = createServerFn({ method: "GET" })
  .validator((data: OutageWindowInput) => overviewInput.parse(data))
  .handler(
    async ({ data }): Promise<UtilitiesOverview> =>
      handleUtilitiesOverview(data),
  );

const utilityGeoUtilityId = z
  .string()
  .min(1)
  .refine(
    (id) =>
      id !== ALL_UTILITIES_ID && listActiveUtilities().some((u) => u.id === id),
    "Unknown or inactive utility",
  )
  .optional()
  .transform((id) => id ?? DEFAULT_UTILITY_ID);

// Geometry is per utility, so unlike the store queries there is no all-utilities
// scope: missing data keeps the previous BENECO default, empty and "*" fail.
export const utilityGeoInput = z.object({ utilityId: utilityGeoUtilityId });

export function parseUtilityGeoInput(data?: { utilityId?: string }): {
  utilityId: string;
} {
  return utilityGeoInput.parse(data ?? {});
}

export const getUtilityGeo = createServerFn({ method: "GET" })
  .validator(parseUtilityGeoInput)
  .handler(
    async ({ data }): Promise<UtilityGeoData> =>
      resolveUtilityGeo(data.utilityId),
  );

export const searchAreasInput = z.object({
  query: z.string().max(100),
  limit: z.number().int().min(1).max(25).optional(),
});

export const searchAreas = createServerFn({ method: "GET" })
  .validator((data: { query: string; limit?: number }) =>
    searchAreasInput.parse(data),
  )
  .handler(
    async ({ data }): Promise<AreaSearchResult[]> => handleSearchAreas(data),
  );

export const getOutageAnalytics = createServerFn({ method: "GET" })
  .validator((data: { window: AnalyticsWindow; utilityId?: string }) =>
    analyticsInput.parse(data),
  )
  .handler(
    async ({ data }): Promise<OutageAnalytics> => handleOutageAnalytics(data),
  );
