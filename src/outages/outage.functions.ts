import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { getOutageServices } from "./composition.ts";
import type { OutagePeriod } from "./types.ts";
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
    const services = getOutageServices();
    return services ? services.overlay.getOverlay(data.period) : [];
  });

export const getUptime = createServerFn({ method: "GET" })
  .validator((data: { window: UptimeWindow }) => windowInput.parse(data))
  .handler(async ({ data }): Promise<UptimeReport | null> => {
    const services = getOutageServices();
    return services ? services.uptime.getUptime(data.window) : null;
  });
