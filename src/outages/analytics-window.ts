// Client-safe: no server imports. analytics.ts pulls in the area matcher
// (node:crypto), so pages import the window list from here.
import type { UptimeWindow } from "./uptime.ts";

export type AnalyticsWindow = Exclude<UptimeWindow, "24h">;
export const ANALYTICS_WINDOWS = [
  "7d",
  "30d",
  "90d",
] as const satisfies readonly AnalyticsWindow[];
