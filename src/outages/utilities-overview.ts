import { tilePsgcFor } from "../lib/psgc.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { linkTwins } from "./advisory/link.ts";
import type { Advisory } from "./advisory/types.ts";
import { toOutage } from "./feed-service.ts";
import {
  type AreaBoundsMap,
  getAreaBounds,
  getPsgcGazetteer,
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

const round5 = (value: number) => Math.round(value * 100_000) / 100_000;

export function centerForUtility(
  municipalities: readonly string[],
  bounds: AreaBoundsMap,
): [number, number] | null {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const pcode of municipalities) {
    const box = bounds[pcode] ?? bounds[tilePsgcFor(pcode)];
    if (!box) continue;
    west = Math.min(west, box[0]);
    south = Math.min(south, box[1]);
    east = Math.max(east, box[2]);
    north = Math.max(north, box[3]);
  }
  if (!Number.isFinite(west)) return null;
  return [round5((west + east) / 2), round5((south + north) / 2)];
}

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
    const bounds = getAreaBounds();
    const gazetteer = getPsgcGazetteer();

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
          center: centerForUtility(utility.municipalities, bounds),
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
      cityNames: gazetteer.cities ?? {},
      provinceNames: gazetteer.provinces ?? {},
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
