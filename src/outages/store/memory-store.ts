import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import { placementKey } from "./codec.ts";
import { advisoryKey, isOpen, overlaps } from "./rules.ts";
import type {
  AdvisoryKey,
  Gap,
  OutageStore,
  PairSet,
  SavedCause,
  SavedPlacement,
  SavedResolution,
  TimeRange,
} from "./types.ts";

export class InMemoryOutageStore implements OutageStore {
  private readonly advisories = new Map<string, Advisory>();
  private readonly gaps: Gap[] = [];
  private pairSet: PairSet | null = null;
  private readonly coverageStarts = new Map<string, number>();
  private readonly resolutions = new Map<string, SavedResolution>();
  private readonly causes = new Map<string, SavedCause>();
  private readonly placements = new Map<string, SavedPlacement>();

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    for (const advisory of advisories) {
      const normalized = {
        ...advisory,
        utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
      };
      this.advisories.set(advisoryKey(normalized), structuredClone(normalized));
    }
  }

  async listAdvisories(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Advisory[]> {
    return [...this.advisories.values()]
      .filter((a) => overlaps(a, range))
      .filter(
        (a) =>
          utilityId === undefined ||
          (a.utilityId ?? DEFAULT_UTILITY_ID) === utilityId,
      )
      .map((a) => structuredClone(a));
  }

  async loadAdvisoriesByKeys(
    keys: readonly AdvisoryKey[],
  ): Promise<Advisory[]> {
    const found: Advisory[] = [];
    for (const key of keys) {
      const advisory = this.advisories.get(advisoryKey(key));
      if (advisory) found.push(structuredClone(advisory));
    }
    return found;
  }

  async deleteAdvisories(keys: readonly AdvisoryKey[]): Promise<void> {
    for (const key of keys) {
      this.advisories.delete(advisoryKey(key));
      this.placements.delete(placementKey(key.utilityId, key.kind, key.id));
    }
  }

  async listOpenAdvisories(utilityId?: string): Promise<Advisory[]> {
    return [...this.advisories.values()]
      .filter(isOpen)
      .filter(
        (a) =>
          utilityId === undefined ||
          (a.utilityId ?? DEFAULT_UTILITY_ID) === utilityId,
      )
      .map((a) => structuredClone(a));
  }

  async savePairs(set: PairSet): Promise<void> {
    this.pairSet = structuredClone(set);
  }

  async loadPairs(): Promise<PairSet | null> {
    return this.pairSet ? structuredClone(this.pairSet) : null;
  }

  async extendCoverage(from: Date, utilityId?: string): Promise<void> {
    const key = utilityId ?? DEFAULT_UTILITY_ID;
    const ms = from.getTime();
    const current = this.coverageStarts.get(key);
    if (current === undefined || ms < current) this.coverageStarts.set(key, ms);
  }

  async loadCoverageStart(utilityId?: string): Promise<Date | null> {
    const ms = this.coverageStarts.get(utilityId ?? DEFAULT_UTILITY_ID);
    return ms === undefined ? null : new Date(ms);
  }

  async loadCoverageStartAll(): Promise<Date | null> {
    if (this.coverageStarts.size === 0) return null;
    return new Date(Math.min(...this.coverageStarts.values()));
  }

  async recordGap(gap: Gap): Promise<void> {
    this.gaps.push(
      structuredClone({
        ...gap,
        utilityId: gap.utilityId ?? DEFAULT_UTILITY_ID,
      }),
    );
  }

  async listGaps(range: TimeRange, utilityId?: string): Promise<Gap[]> {
    return this.gaps
      .filter(
        (g) =>
          g.at.getTime() >= range.from.getTime() &&
          g.at.getTime() <= range.to.getTime(),
      )
      .filter(
        (g) =>
          utilityId === undefined ||
          (g.utilityId ?? DEFAULT_UTILITY_ID) === utilityId,
      )
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((g) => structuredClone(g));
  }

  async saveResolution(saved: SavedResolution): Promise<void> {
    this.resolutions.set(saved.key, structuredClone(saved));
  }

  async loadResolutions(
    keys: readonly string[],
  ): Promise<Map<string, SavedResolution>> {
    const found = new Map<string, SavedResolution>();
    for (const key of keys) {
      const saved = this.resolutions.get(key);
      if (saved) found.set(key, structuredClone(saved));
    }
    return found;
  }

  async saveCauses(saved: readonly SavedCause[]): Promise<void> {
    for (const cause of saved)
      this.causes.set(cause.key, structuredClone(cause));
  }

  async loadCauses(): Promise<Map<string, SavedCause>> {
    return structuredClone(this.causes);
  }

  async savePlacements(placements: readonly SavedPlacement[]): Promise<void> {
    for (const placement of placements) {
      this.placements.set(
        placementKey(placement.utilityId, placement.kind, placement.id),
        structuredClone(placement),
      );
    }
  }

  async loadPlacements(
    keys: readonly AdvisoryKey[],
  ): Promise<Map<string, SavedPlacement>> {
    const found = new Map<string, SavedPlacement>();
    for (const { utilityId, kind, id } of keys) {
      const key = placementKey(utilityId, kind, id);
      const placement = this.placements.get(key);
      if (placement) found.set(key, structuredClone(placement));
    }
    return found;
  }

  async listPlacements(
    range: TimeRange,
    utilityId?: string,
  ): Promise<Map<string, SavedPlacement>> {
    const found = new Map<string, SavedPlacement>();
    for (const advisory of await this.listAdvisories(range, utilityId)) {
      const key = placementKey(
        advisory.utilityId ?? DEFAULT_UTILITY_ID,
        advisory.kind,
        advisory.id,
      );
      const placement = this.placements.get(key);
      if (placement) found.set(key, structuredClone(placement));
    }
    return found;
  }
}
