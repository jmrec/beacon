import { createJsonFetcher } from "./http.ts";
import { mappingResponseSchema } from "./schema.ts";
import type { FeederBarangayPair, PairMappingSource } from "./types.ts";

export interface MappingClientOptions {
  url: string;
  fetch?: typeof fetch;
}

export class BenecoMappingClient implements PairMappingSource {
  private readonly url: string;
  private readonly fetcher: ReturnType<typeof createJsonFetcher>;

  constructor(options: MappingClientOptions) {
    this.url = options.url;
    this.fetcher = createJsonFetcher(options.fetch);
  }

  async fetchPairs(signal?: AbortSignal): Promise<FeederBarangayPair[]> {
    const rows = await this.fetcher(this.url, {
      schema: mappingResponseSchema,
      signal,
    });
    return rows.flatMap((row) =>
      row.feeder
        .split(",")
        .map((feeder) => feeder.trim())
        .filter(Boolean)
        .map((feeder) => ({
          feeder,
          barangayId: row.barangayid,
          barangay: row.barangay,
          municipality: row.municipality,
        })),
    );
  }
}
