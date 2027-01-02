import type { PlacedBy } from "../../components/area-overlay.ts";
import type {
  AreaResolution,
  BarangayScope,
} from "../../resolver/area-types.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";

export type GapSource = "advisories" | "mapping";

export interface Gap {
  at: Date;
  source: GapSource;
  reason: string;
  utilityId?: string;
}

export interface PairSet {
  pairs: FeederBarangayPair[];
  refreshedAt: Date;
}

export interface TimeRange {
  from: Date;
  to: Date;
}

export interface AdvisoryKey {
  utilityId: string;
  kind: Advisory["kind"];
  id: number;
}

export interface AdvisoryStore {
  upsertAdvisories(advisories: readonly Advisory[]): Promise<void>;
  listAdvisories(range: TimeRange, utilityId?: string): Promise<Advisory[]>;
  loadAdvisoriesByKeys(keys: readonly AdvisoryKey[]): Promise<Advisory[]>;
  /** Removes these advisories and any placements keyed by the same (utilityId, kind, id). Missing keys are a no-op. */
  deleteAdvisories(keys: readonly AdvisoryKey[]): Promise<void>;
  listOpenAdvisories(utilityId?: string): Promise<Advisory[]>;
}

export interface ReferenceStore {
  savePairs(set: PairSet): Promise<void>;
  loadPairs(): Promise<PairSet | null>;
  extendCoverage(from: Date, utilityId?: string): Promise<void>;
  loadCoverageStart(utilityId?: string): Promise<Date | null>;
  /** Earliest coverage start across every tracked utility. */
  loadCoverageStartAll(): Promise<Date | null>;
}

export interface GapStore {
  recordGap(gap: Gap): Promise<void>;
  listGaps(range: TimeRange, utilityId?: string): Promise<Gap[]>;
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
  /** `AreaMatcher.version()` when saved; absent on older rows. */
  gazetteerVersion?: string;
}

export interface ResolutionStore {
  saveResolution(saved: SavedResolution): Promise<void>;
  /** The saved answers for these keys; keys with none are left out. */
  loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>>;
}

/** The category the AI gave one cause wording, kept so it is sorted once. */
export interface SavedCause {
  /** `normalizeCause(reason).key`. */
  key: string;
  /** A `CauseId`; a person may correct it by editing the row. */
  category: string;
  model: string;
  classifiedAt: Date;
}

export interface CauseStore {
  saveCauses(saved: readonly SavedCause[]): Promise<void>;
  loadCauses(): Promise<Map<string, SavedCause>>;
}

export interface SavedPlacement {
  utilityId: string;
  kind: Advisory["kind"];
  id: number;
  areaKey: string;
  gazetteerVersion: string;
  /** `MATCHING_RULES_VERSION` when saved; absent on older rows. */
  rulesVersion?: string;
  placedBy: PlacedBy;
  affected: Record<string, BarangayScope>;
  aiPcodes?: string[];
  unresolved: string[];
  updatedAt: Date;
  /** Exact resolution used for the overlay; absent on older rows. */
  resolution?: AreaResolution;
  /** Whether the code matcher read the advisory completely; absent on older rows. */
  rulesComplete?: boolean;
}

export interface PlacementStore {
  savePlacements(placements: readonly SavedPlacement[]): Promise<void>;
  loadPlacements(
    keys: readonly AdvisoryKey[],
  ): Promise<Map<string, SavedPlacement>>;
  /** The saved placements of the advisories `listAdvisories(range, utilityId)` would return, in one read. */
  listPlacements(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Map<string, SavedPlacement>>;
}

export type OutageStore = AdvisoryStore &
  ReferenceStore &
  GapStore &
  ResolutionStore &
  CauseStore &
  PlacementStore;
