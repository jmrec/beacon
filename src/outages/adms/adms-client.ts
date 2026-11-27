import { SystemClock } from "./clock.ts";
import { createJsonFetcher } from "./http.ts";
import { type AdmsResponse, admsResponseSchema } from "./schema.ts";
import type {
  AdmsBarangay,
  AdmsSnapshot,
  Clock,
  OutageSource,
} from "./types.ts";

export interface AdmsClientOptions {
  url: string;
  clock?: Clock;
  fetch?: typeof fetch;
}

export class AdmsClient implements OutageSource {
  private readonly url: string;
  private readonly clock: Clock;
  private readonly fetcher: ReturnType<typeof createJsonFetcher>;

  constructor(options: AdmsClientOptions) {
    this.url = options.url;
    this.clock = options.clock ?? new SystemClock();
    this.fetcher = createJsonFetcher(options.fetch);
  }

  async fetchSnapshot(signal?: AbortSignal): Promise<AdmsSnapshot> {
    const raw = await this.fetcher(this.url, {
      params: { mergePolygons: 1, includeBarangays: 1 },
      schema: admsResponseSchema,
      signal,
    });
    return toSnapshot(raw, this.clock.now());
  }
}

export function toSnapshot(raw: AdmsResponse, fetchedAt: Date): AdmsSnapshot {
  const feederIds = new Set<string>();
  let affectedConsumers = 0;
  let updatedAt: Date | null = null;

  for (const { properties } of raw.features) {
    for (const id of properties.feederids) feederIds.add(id);
    affectedConsumers += properties.affected_consumers;
    for (const detail of properties.outage_details) {
      if (!detail.updated_at) continue;
      const at = new Date(detail.updated_at);
      if (Number.isNaN(at.getTime())) continue;
      if (!updatedAt || at > updatedAt) updatedAt = at;
    }
  }

  const barangays: AdmsBarangay[] = (raw.barangays?.features ?? []).map(
    ({ properties: p }) => ({
      municipality: p.municipality,
      barangay: p.barangay,
      affectedConsumers: p.affected_consumers,
      overlapAreaM2: p.overlap_area_m2,
    }),
  );

  const footprint = raw.features.find((f) => f.geometry)?.geometry ?? null;

  return {
    fetchedAt,
    updatedAt,
    footprint: footprint as AdmsSnapshot["footprint"],
    feederIds: [...feederIds].sort(),
    affectedConsumers,
    barangays,
  };
}
