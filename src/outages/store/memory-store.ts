import { SystemClock } from "../adms/clock.ts";
import type { Clock } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import { advisoryKey, isExpired, isOpen, overlaps } from "./rules.ts";
import type {
  Gap,
  OutageStore,
  PairSet,
  SavedResolution,
  TimeRange,
} from "./types.ts";

export class InMemoryOutageStore implements OutageStore {
  private readonly clock: Clock;
  private readonly advisories = new Map<string, Advisory>();
  private gaps: Gap[] = [];
  private pairSet: PairSet | null = null;
  private coverageStart: Date | null = null;
  private readonly resolutions = new Map<string, SavedResolution>();
  private lock: { owner: string; expiresAt: number } | null = null;

  constructor(options: { clock?: Clock } = {}) {
    this.clock = options.clock ?? new SystemClock();
  }

  async upsertAdvisories(advisories: readonly Advisory[]): Promise<void> {
    for (const advisory of advisories) {
      this.advisories.set(advisoryKey(advisory), structuredClone(advisory));
    }
  }

  async listAdvisories(range: TimeRange): Promise<Advisory[]> {
    return [...this.advisories.values()]
      .filter((a) => overlaps(a, range))
      .map((a) => structuredClone(a));
  }

  async listOpenAdvisories(): Promise<Advisory[]> {
    return [...this.advisories.values()]
      .filter(isOpen)
      .map((a) => structuredClone(a));
  }

  async savePairs(set: PairSet): Promise<void> {
    this.pairSet = structuredClone(set);
  }

  async loadPairs(): Promise<PairSet | null> {
    return this.pairSet ? structuredClone(this.pairSet) : null;
  }

  async extendCoverage(from: Date): Promise<void> {
    if (!this.coverageStart || from < this.coverageStart) {
      this.coverageStart = new Date(from);
    }
  }

  async loadCoverageStart(): Promise<Date | null> {
    return this.coverageStart ? new Date(this.coverageStart) : null;
  }

  async recordGap(gap: Gap): Promise<void> {
    this.gaps.push(structuredClone(gap));
  }

  async listGaps(range: TimeRange): Promise<Gap[]> {
    return this.gaps
      .filter(
        (g) =>
          g.at.getTime() >= range.from.getTime() &&
          g.at.getTime() <= range.to.getTime(),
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

  async acquireLock(owner: string, ttlMs: number): Promise<boolean> {
    const now = this.clock.now().getTime();
    if (this.lock && this.lock.expiresAt > now) return false;
    this.lock = { owner, expiresAt: now + ttlMs };
    return true;
  }

  async releaseLock(owner: string): Promise<void> {
    if (this.lock?.owner === owner) this.lock = null;
  }

  async trim(before: Date): Promise<void> {
    for (const [key, advisory] of this.advisories) {
      if (isExpired(advisory, before)) this.advisories.delete(key);
    }
    this.gaps = this.gaps.filter((g) => g.at.getTime() >= before.getTime());
  }
}
