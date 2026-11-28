import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { getOutageServices } from "./composition.ts";
import type { OutageFeed, OutagePeriod } from "./types.ts";
import {
  UPTIME_WINDOWS,
  type UptimeReport,
  type UptimeWindow,
} from "./uptime.ts";

const periodInput = z.object({
  period: z.enum(["today", "this_week", "last_week"]),
});

const windowInput = z.object({
  window: z.enum(UPTIME_WINDOWS as [UptimeWindow, ...UptimeWindow[]]),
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

export const getUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow }) => windowInput.parse(data))
  .handler(async ({ data }): Promise<UptimeReport> => {
    const { uptime } = await getOutageServices();
    return uptime.getUptime(data.window);
  });
