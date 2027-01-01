import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import type { OutageAnalytics } from "./analytics.ts";
import type { AnalyticsWindow } from "./analytics-window.ts";
import type { AreaSearchResult } from "./area-search.ts";
import { getOutageServices } from "./composition.ts";
import {
  ensureGeoBundleLoaded,
  getUtilityGeoData,
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
  type UtilityGeoData,
} from "./geo-bundle.ts";
import {
  type OutageQueryInput,
  type OutageWindowInput,
  toOutageQuery,
} from "./outage-range.ts";
import type { OutageFeed } from "./types.ts";
import type {
  BarangayUptime,
  UptimeBarangay,
  UptimeReport,
  UptimeWindow,
} from "./uptime.ts";
import type { UtilitiesOverview } from "./utilities-overview.ts";

export type OutageServices = Awaited<ReturnType<typeof getOutageServices>>;

export async function handleOutageOverlay(
  data: OutageQueryInput,
  services?: OutageServices,
): Promise<AreaOverlayOutage[]> {
  const { overlay } = services ?? (await getOutageServices());
  return overlay.getOverlay(toOutageQuery(data), data.utilityId);
}

export async function handleOutageFeed(
  data: OutageQueryInput,
  services?: OutageServices,
): Promise<OutageFeed> {
  const { feed } = services ?? (await getOutageServices());
  return feed.getFeed(toOutageQuery(data), data.utilityId);
}

export async function handleListUptimeBarangays(
  data: { utilityId?: string },
  services?: OutageServices,
): Promise<UptimeBarangay[]> {
  const { uptime } = services ?? (await getOutageServices());
  return uptime.listBarangays(data.utilityId);
}

export async function handleBarangayUptime(
  data: { window: UptimeWindow; pcode: string; utilityId?: string },
  services?: OutageServices,
): Promise<BarangayUptime | null> {
  const { uptime } = services ?? (await getOutageServices());
  return uptime.getBarangayUptime(data.window, data.pcode, data.utilityId);
}

export async function handleUptime(
  data: { window: UptimeWindow; utilityId?: string },
  services?: OutageServices,
): Promise<UptimeReport> {
  const { uptime } = services ?? (await getOutageServices());
  return uptime.getUptime(data.window, data.utilityId);
}

export async function handleUtilitiesOverview(
  data: OutageWindowInput,
  services?: OutageServices,
): Promise<UtilitiesOverview> {
  const { overview } = services ?? (await getOutageServices());
  return overview.getOverview(toOutageQuery(data));
}

export interface UtilityGeoDeps {
  isFullGeoBundleLoaded: typeof isFullGeoBundleLoaded;
  getUtilityGeoData: typeof getUtilityGeoData;
  loadUtilityGeoSlice: typeof loadUtilityGeoSlice;
  ensureGeoBundleLoaded: typeof ensureGeoBundleLoaded;
}

const defaultGeoDeps: UtilityGeoDeps = {
  isFullGeoBundleLoaded,
  getUtilityGeoData,
  loadUtilityGeoSlice,
  ensureGeoBundleLoaded,
};

export async function resolveUtilityGeo(
  utilityId: string,
  deps: UtilityGeoDeps = defaultGeoDeps,
): Promise<UtilityGeoData> {
  if (deps.isFullGeoBundleLoaded()) return deps.getUtilityGeoData(utilityId);
  const slice = await deps.loadUtilityGeoSlice(utilityId);
  if (slice) {
    return {
      bounds: slice.bounds,
      cityNames: slice.cityNames,
      provinceNames: slice.provinceNames,
      barangaysByCity: slice.barangaysByCity,
    };
  }
  try {
    await deps.ensureGeoBundleLoaded();
    return deps.getUtilityGeoData(utilityId);
  } catch {
    return {
      bounds: {},
      cityNames: {},
      provinceNames: {},
      barangaysByCity: {},
    };
  }
}

export async function handleSearchAreas(
  data: { query: string; limit?: number },
  services?: OutageServices,
): Promise<AreaSearchResult[]> {
  const { areaSearch } = services ?? (await getOutageServices());
  return areaSearch.search(data.query, data.limit ?? 10);
}

export async function handleOutageAnalytics(
  data: { window: AnalyticsWindow; utilityId?: string },
  services?: OutageServices,
): Promise<OutageAnalytics> {
  const { analytics } = services ?? (await getOutageServices());
  return analytics.getAnalytics(data.window, data.utilityId);
}
