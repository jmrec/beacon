import type {
  AnalyticsWindow,
  OutageAnalytics,
} from "../../outages/analytics.ts";
import { requireHistory } from "./access.ts";

/** What the heatmap needs and an API caller does not. */
type ApiAnalytics = Omit<OutageAnalytics, "points" | "heatmapMeta">;

export async function getAnalyticsReport(
  input: { utilityId: string; window: AnalyticsWindow },
  deps: {
    analytics: {
      getAnalytics(
        window: AnalyticsWindow,
        utilityId?: string,
      ): Promise<OutageAnalytics>;
    };
  },
): Promise<ApiAnalytics> {
  requireHistory(input.utilityId);
  const {
    points: _points,
    heatmapMeta: _meta,
    ...report
  } = await deps.analytics.getAnalytics(input.window, input.utilityId);
  return report;
}
