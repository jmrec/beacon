import type { AreaResolution } from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";

export type GapSource = "advisories" | "mapping";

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
  extendCoverage(from: Date): Promise<void>;
  loadCoverageStart(): Promise<Date | null>;
}

export interface GapStore {
  recordGap(gap: Gap): Promise<void>;
  listGaps(range: TimeRange): Promise<Gap[]>;
}

/** An AI answer for one area text, saved so the same text is never sent twice. */
export interface SavedResolution {
  /** `resolutionKey(text, feeder)`: changes when BENECO edits the text. */
  key: string;
  resolution: AreaResolution;
  provider: string;
  model: string;
  attempts: number;
  tokens: number;
  cost: number;
  durationMs: number;
  resolvedAt: Date;
}

export interface ResolutionStore {
  saveResolution(saved: SavedResolution): Promise<void>;
  /** The saved answers for these keys; keys with none are left out. */
  loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>>;
}

export interface LockStore {
  acquireLock(owner: string, ttlMs: number): Promise<boolean>;
  releaseLock(owner: string): Promise<void>;
}

export interface OutageStore
  extends AdvisoryStore,
    ReferenceStore,
    GapStore,
    ResolutionStore,
    LockStore {
  trim(before: Date): Promise<void>;
}
