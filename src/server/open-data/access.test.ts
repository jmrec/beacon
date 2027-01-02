import { describe, expect, it, vi } from "vitest";
import { listActiveUtilities } from "../../outages/utilities.ts";
import {
  historyAllowedFor,
  historyAvailable,
  requireHistory,
} from "./access.ts";
import { getAnalyticsReport } from "./analytics.ts";

describe("history access", () => {
  it("allows BENECO and refuses every other active utility", () => {
    expect(historyAvailable("beneco")).toBe(true);
    const others = listActiveUtilities().filter((u) => u.id !== "beneco");
    expect(others.length).toBeGreaterThan(100);
    expect(others.filter((u) => historyAvailable(u.id))).toEqual([]);
  });

  it("refuses by default a source type nobody has listed", () => {
    expect(historyAllowedFor("beneco-adms")).toBe(true);
    for (const sourceType of ["brownoutba", "html", "some-new-source", ""]) {
      expect(historyAllowedFor(sourceType)).toBe(false);
    }
  });

  it("refuses unknown utilities and explains the refusal", () => {
    expect(() => requireHistory("nope")).toThrow(
      expect.objectContaining({ status: 400, code: "INVALID_UTILITY" }),
    );
    expect(() => requireHistory("aleco")).toThrow(
      expect.objectContaining({ status: 403, code: "HISTORY_NOT_AVAILABLE" }),
    );
  });

  it("also guards analytics inside the query", async () => {
    const analytics = { getAnalytics: vi.fn() };
    await expect(
      getAnalyticsReport({ utilityId: "aleco", window: "30d" }, { analytics }),
    ).rejects.toMatchObject({ code: "HISTORY_NOT_AVAILABLE" });
    expect(analytics.getAnalytics).not.toHaveBeenCalled();
  });

  it("leaves the heatmap points out of analytics", async () => {
    const analytics = {
      getAnalytics: vi.fn(async () => ({
        window: "30d",
        points: [{ pcode: "1", lat: 1, lon: 1 }],
        heatmapMeta: { method: "bbox" },
        totals: { outages: 1 },
      })),
    };
    const report = await getAnalyticsReport(
      { utilityId: "beneco", window: "30d" },
      { analytics: analytics as never },
    );
    expect(report).toEqual({ window: "30d", totals: { outages: 1 } });
  });
});
