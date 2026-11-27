import type { MultiPolygon, Polygon } from "geojson";

export interface Clock {
  now(): Date;
}

export interface FeederBarangayPair {
  feeder: string;
  barangayId: number;
  barangay: string;
  municipality: string;
}

export interface AdmsBarangay {
  municipality: string;
  barangay: string;
  affectedConsumers: number;
  overlapAreaM2: number;
}

export interface AdmsSnapshot {
  fetchedAt: Date;
  updatedAt: Date | null;
  footprint: MultiPolygon | Polygon | null;
  feederIds: string[];
  affectedConsumers: number;
  barangays: AdmsBarangay[];
}

export interface PairOutage {
  pair: FeederBarangayPair;
  affectedConsumers: number;
  overlapAreaM2: number;
}

export interface Attribution {
  out: PairOutage[];
  feederUnknown: AdmsBarangay[];
}

export interface OutageSource {
  fetchSnapshot(signal?: AbortSignal): Promise<AdmsSnapshot>;
}

export interface PairMappingSource {
  fetchPairs(signal?: AbortSignal): Promise<FeederBarangayPair[]>;
}
