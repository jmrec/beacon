import type { AdmsSnapshot, FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";

export type GapSource = "advisories" | "adms" | "mapping";

export interface Gap {
  at: Date;
  source: GapSource;
  reason: string;
}

export interface PairSet {
  pairs: FeederBarangayPair[];
  refreshedAt: Date;
}

export interface TimeRange {
  from: Date;
  to: Date;
}

export interface AdvisoryStore {
  upsertAdvisories(advisories: readonly Advisory[]): Promise<void>;
  listAdvisories(range: TimeRange): Promise<Advisory[]>;
  listOpenAdvisories(): Promise<Advisory[]>;
}

export interface ReferenceStore {
  savePairs(set: PairSet): Promise<void>;
  loadPairs(): Promise<PairSet | null>;
  markCoverageStart(at: Date): Promise<void>;
  loadCoverageStart(): Promise<Date | null>;
  saveSnapshot(snapshot: AdmsSnapshot): Promise<void>;
  loadSnapshot(): Promise<AdmsSnapshot | null>;
}

export interface GapStore {
  recordGap(gap: Gap): Promise<void>;
  listGaps(range: TimeRange): Promise<Gap[]>;
}

export interface LockStore {
  acquireLock(owner: string, ttlMs: number): Promise<boolean>;
  releaseLock(owner: string): Promise<void>;
}

export interface OutageStore
  extends AdvisoryStore,
    ReferenceStore,
    GapStore,
    LockStore {
  trim(before: Date): Promise<void>;
}
