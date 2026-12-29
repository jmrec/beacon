import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { toOutage } from "./feed-service.ts";
import {
  centerForUtility,
  getAreaBounds,
  getPsgcGazetteer,
  isFullGeoBundleLoaded,
  loadNationalGeoIndex,
} from "./geo-bundle.ts";
import { periodSpan } from "./periods.ts";
import type { OutageStore } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";
import {
  DEFAULT_UTILITY_ID,
  listActiveUtilities,
  type UtilityCapabilities,
} from "./utilities.ts";

export type IslandGroup = "luzon" | "visayas" | "mindanao";

export interface UtilityNoticeCounts {
  total: number;
  ongoing: number;
  scheduled: number;
  unscheduled: number;
}

export interface UtilityOverviewItem {
  id: string;
  shortName: string;
  name: string;
  island: IslandGroup;
  municipalityCount: number;
  capabilities: UtilityCapabilities;
  counts: UtilityNoticeCounts;
  center: [number, number] | null;
}

export interface UtilitiesOverview {
  period: OutagePeriod;
  generatedAt: string;
  utilities: UtilityOverviewItem[];
  cityNames?: Record<string, string>;
  provinceNames?: Record<string, string>;
  totals: {
    utilities: number;
    utilitiesWithNotices: number;
    notices: number;
    ongoing: number;
  };
}

const LUZON = new Set(["01", "02", "03", "04", "05", "13", "14", "17"]);
const VISAYAS = new Set(["06", "07", "08", "18"]);
const MINDANAO = new Set(["09", "10", "11", "12", "16", "19"]);

export function islandForMunicipalities(
  municipalities: readonly string[],
): IslandGroup {
  const prefix = municipalities[0]?.slice(0, 2);
  if (prefix && VISAYAS.has(prefix)) return "visayas";
  if (prefix && MINDANAO.has(prefix)) return "mindanao";
  if (prefix && LUZON.has(prefix)) return "luzon";
  return "luzon";
}

export { centerForUtility } from "./geo-bundle.ts";

export class UtilitiesOverviewService {
  private readonly store: OutageStore;
  private readonly clock: Clock;

  constructor(options: { store: OutageStore; clock?: Clock }) {
    this.store = options.store;
    this.clock = options.clock ?? new SystemClock();
  }

  async getOverview(period: OutagePeriod): Promise<UtilitiesOverview> {
    const now = this.clock.now();
    const advisories = await this.store.listAdvisories(periodSpan(period, now));
    let cities: Record<string, string>;
    let provinces: Record<string, string>;
    let centers: Record<string, [number, number] | null>;
    if (isFullGeoBundleLoaded()) {
      const bounds = getAreaBounds();
      const gazetteer = getPsgcGazetteer();
      cities = gazetteer.cities ?? {};
      provinces = gazetteer.provinces ?? {};
      centers = Object.fromEntries(
        listActiveUtilities().map((utility) => [
          utility.id,
          centerForUtility(utility.municipalities, bounds),
        ]),
      );
    } else {
      const index = await loadNationalGeoIndex();
      cities = index?.cities ?? {};
      provinces = index?.provinces ?? {};
      centers = index?.utilityCenters ?? {};
    }

    const byUtility = new Map<string, Advisory[]>();
    for (const advisory of advisories) {
      const id = advisory.utilityId ?? DEFAULT_UTILITY_ID;
      const group = byUtility.get(id);
      if (group) group.push(advisory);
      else byUtility.set(id, [advisory]);
    }

    const utilities: UtilityOverviewItem[] = listActiveUtilities().map(
      (utility) => {
        const group = byUtility.get(utility.id) ?? [];
        const counts: UtilityNoticeCounts = {
          total: 0,
          ongoing: 0,
          scheduled: 0,
          unscheduled: 0,
        };
        for (const advisory of linkTwins(group, now)) {
          const outage = toOutage(advisory, now);
          if (!outage || outage.status.state === "cancelled") continue;
          counts.total += 1;
          if (outage.status.state === "ongoing") counts.ongoing += 1;
          if (outage.kind === "scheduled") counts.scheduled += 1;
          else counts.unscheduled += 1;
        }
        return {
          id: utility.id,
          shortName: utility.shortName,
          name: utility.name,
          island: islandForMunicipalities(utility.municipalities),
          municipalityCount: utility.municipalities.length,
          capabilities: utility.capabilities,
          counts,
          center: centers[utility.id] ?? null,
        };
      },
    );

    utilities.sort(
      (a, b) =>
        b.counts.total - a.counts.total ||
        b.counts.ongoing - a.counts.ongoing ||
        a.shortName.localeCompare(b.shortName, undefined, {
          sensitivity: "base",
        }),
    );

    return {
      period,
      generatedAt: now.toISOString(),
      utilities,
      cityNames: cities,
      provinceNames: provinces,
      totals: {
        utilities: utilities.length,
        utilitiesWithNotices: utilities.filter((u) => u.counts.total > 0)
          .length,
        notices: utilities.reduce((sum, u) => sum + u.counts.total, 0),
        ongoing: utilities.reduce((sum, u) => sum + u.counts.ongoing, 0),
      },
    };
  }
}
