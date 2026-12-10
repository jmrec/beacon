export interface Clock {
  now(): Date;
}

export interface FeederBarangayPair {
  feeder: string;
  barangayId: number;
  barangay: string;
  municipality: string;
}

export interface PairMappingSource {
  fetchPairs(signal?: AbortSignal): Promise<FeederBarangayPair[]>;
}
