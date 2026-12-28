import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { normalizeLegacyPcode } from "../lib/psgc.ts";
import type { OutageAnalytics } from "./analytics.ts";
import { ANALYTICS_WINDOWS, type AnalyticsWindow } from "./analytics-window.ts";
import { getOutageServices } from "./composition.ts";
import type { OutageFeed, OutagePeriod } from "./types.ts";
import type {
  BarangayUptime,
  UptimeBarangay,
  UptimeReport,
  UptimeWindow,
} from "./uptime.ts";

const UPTIME_WINDOW_VALUES = [
  "24h",
  "7d",
  "30d",
  "90d",
] as const satisfies readonly UptimeWindow[];

const periodInput = z.object({
  period: z.enum(["today", "this_week", "last_week"]),
});

const windowInput = z.object({
  window: z.enum(UPTIME_WINDOW_VALUES),
});

export const getOutageOverlay = createServerFn({ method: "GET" })
  .validator((data: { period: OutagePeriod }) => periodInput.parse(data))
  .handler(async ({ data }): Promise<AreaOverlayOutage[]> => {
    const { overlay } = await getOutageServices();
    return overlay.getOverlay(data.period);
  });

export const getOutageFeed = createServerFn({ method: "GET" })
  .validator((data: { period: OutagePeriod }) => periodInput.parse(data))
  .handler(async ({ data }): Promise<OutageFeed> => {
    const { feed } = await getOutageServices();
    return feed.getFeed(data.period);
  });

export const barangayWindowInput = windowInput.extend({
  pcode: z
    .string()
    .transform((v) => normalizeLegacyPcode(v) ?? v)
    .pipe(z.string().regex(/^\d{10}$/)),
});

export const listUptimeBarangays = createServerFn({ method: "GET" }).handler(
  async (): Promise<UptimeBarangay[]> => {
    const { uptime } = await getOutageServices();
    return uptime.listBarangays();
  },
);

export const getBarangayUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow; pcode: string }) =>
    barangayWindowInput.parse(data),
  )
  .handler(async ({ data }): Promise<BarangayUptime | null> => {
    const { uptime } = await getOutageServices();
    return uptime.getBarangayUptime(data.window, data.pcode);
  });

export const getUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow }) => windowInput.parse(data))
  .handler(async ({ data }): Promise<UptimeReport> => {
    const { uptime } = await getOutageServices();
    return uptime.getUptime(data.window);
  });

const analyticsInput = z.object({
  window: z.enum(ANALYTICS_WINDOWS),
});

export const getOutageAnalytics = createServerFn({ method: "GET" })
  .validator((data: { window: AnalyticsWindow }) => analyticsInput.parse(data))
  .handler(async ({ data }): Promise<OutageAnalytics> => {
    const { analytics } = await getOutageServices();
    return analytics.getAnalytics(data.window);
  });
