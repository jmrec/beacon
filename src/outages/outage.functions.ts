import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { normalizeLegacyPcode } from "../lib/psgc.ts";
import type { OutageAnalytics } from "./analytics.ts";
import { ANALYTICS_WINDOWS, type AnalyticsWindow } from "./analytics-window.ts";
import { getOutageServices } from "./composition.ts";
import {
  ensureGeoBundleLoaded,
  getUtilityGeoData,
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
  type UtilityGeoData,
} from "./geo-bundle.ts";
import type { OutageFeed, OutagePeriod } from "./types.ts";
import type {
  BarangayUptime,
  UptimeBarangay,
  UptimeReport,
  UptimeWindow,
} from "./uptime.ts";
import { DEFAULT_UTILITY_ID, listActiveUtilities } from "./utilities.ts";
import type { UtilitiesOverview } from "./utilities-overview.ts";

const UPTIME_WINDOW_VALUES = [
  "24h",
  "7d",
  "30d",
  "90d",
] as const satisfies readonly UptimeWindow[];

const utilityId = z
  .string()
  .min(1)
  .refine(
    (id) => listActiveUtilities().some((u) => u.id === id),
    "Unknown or inactive utility",
  )
  .optional();

const periodInput = z.object({
  period: z.enum(["today", "this_week", "last_week"]),
  utilityId,
});

const windowInput = z.object({
  window: z.enum(UPTIME_WINDOW_VALUES),
  utilityId,
});

export const getOutageOverlay = createServerFn({ method: "GET" })
  .validator((data: { period: OutagePeriod; utilityId?: string }) =>
    periodInput.parse(data),
  )
  .handler(async ({ data }): Promise<AreaOverlayOutage[]> => {
    const { overlay } = await getOutageServices();
    return overlay.getOverlay(
      data.period,
      data.utilityId ?? DEFAULT_UTILITY_ID,
    );
  });

export const getOutageFeed = createServerFn({ method: "GET" })
  .validator((data: { period: OutagePeriod; utilityId?: string }) =>
    periodInput.parse(data),
  )
  .handler(async ({ data }): Promise<OutageFeed> => {
    const { feed } = await getOutageServices();
    return feed.getFeed(data.period, data.utilityId ?? DEFAULT_UTILITY_ID);
  });

export const barangayWindowInput = windowInput.extend({
  pcode: z
    .string()
    .transform((v) => normalizeLegacyPcode(v) ?? v)
    .pipe(z.string().regex(/^\d{10}$/)),
});

const listUptimeBarangaysInput = z.object({ utilityId });

export const listUptimeBarangays = createServerFn({ method: "GET" })
  .validator((data?: { utilityId?: string }) =>
    listUptimeBarangaysInput.parse(data ?? {}),
  )
  .handler(async ({ data }): Promise<UptimeBarangay[]> => {
    const { uptime } = await getOutageServices();
    return uptime.listBarangays(data.utilityId ?? DEFAULT_UTILITY_ID);
  });

export const getBarangayUptime = createServerFn({ method: "GET" })
  .validator(
    (data: { window: UptimeWindow; pcode: string; utilityId?: string }) =>
      barangayWindowInput.parse(data),
  )
  .handler(async ({ data }): Promise<BarangayUptime | null> => {
    const { uptime } = await getOutageServices();
    return uptime.getBarangayUptime(
      data.window,
      data.pcode,
      data.utilityId ?? DEFAULT_UTILITY_ID,
    );
  });

export const getUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow; utilityId?: string }) =>
    windowInput.parse(data),
  )
  .handler(async ({ data }): Promise<UptimeReport> => {
    const { uptime } = await getOutageServices();
    return uptime.getUptime(data.window, data.utilityId ?? DEFAULT_UTILITY_ID);
  });

const analyticsInput = z.object({
  window: z.enum(ANALYTICS_WINDOWS),
  utilityId,
});

const overviewInput = z.object({
  period: z.enum(["today", "this_week", "last_week"]),
});

export const getUtilitiesOverview = createServerFn({ method: "GET" })
  .validator((data: { period: OutagePeriod }) => overviewInput.parse(data))
  .handler(async ({ data }): Promise<UtilitiesOverview> => {
    const { overview } = await getOutageServices();
    return overview.getOverview(data.period);
  });

export const getUtilityGeo = createServerFn({ method: "GET" })
  .validator((data?: { utilityId?: string }) =>
    z.object({ utilityId }).parse(data ?? {}),
  )
  .handler(async ({ data }): Promise<UtilityGeoData> => {
    const utilityId = data.utilityId ?? DEFAULT_UTILITY_ID;
    if (isFullGeoBundleLoaded()) return getUtilityGeoData(utilityId);
    const slice = await loadUtilityGeoSlice(utilityId);
    if (slice) {
      return {
        bounds: slice.bounds,
        cityNames: slice.cityNames,
        provinceNames: slice.provinceNames,
        barangaysByCity: slice.barangaysByCity,
      };
    }
    try {
      await ensureGeoBundleLoaded();
      return getUtilityGeoData(utilityId);
    } catch {
      return {
        bounds: {},
        cityNames: {},
        provinceNames: {},
        barangaysByCity: {},
      };
    }
  });

export const getOutageAnalytics = createServerFn({ method: "GET" })
  .validator((data: { window: AnalyticsWindow; utilityId?: string }) =>
    analyticsInput.parse(data),
  )
  .handler(async ({ data }): Promise<OutageAnalytics> => {
    const { analytics } = await getOutageServices();
    return analytics.getAnalytics(
      data.window,
      data.utilityId ?? DEFAULT_UTILITY_ID,
    );
  });
