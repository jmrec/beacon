import { SystemClock } from "./adms/clock.ts";
import type {
  AdmsSnapshot,
  Clock,
  OutageSource,
  PairMappingSource,
} from "./adms/types.ts";
import type { Advisory, AdvisorySource } from "./advisory/types.ts";
import { periodRange } from "./periods.ts";
import type { OutageStore } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface PollerLogger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

export interface OutagePollerOptions {
  advisories: AdvisorySource;
  mapping: PairMappingSource;
  store: OutageStore;
  adms?: OutageSource;
  clock?: Clock;
  logger?: PollerLogger;
  owner?: string;
  periods?: readonly OutagePeriod[];
  intervalMs?: number;
  retentionMs?: number;
  mappingRefreshMs?: number;
  admsMaxAgeMs?: number;
}

export type MappingStatus = "cached" | "refreshed" | "failed";
export type AdmsStatus = "disabled" | "fresh" | "stale" | "unavailable";

export interface PollResult {
  ran: boolean;
  advisories: number;
  open: number;
  gaps: number;
  withdrawn: number;
  mapping: MappingStatus;
  adms: AdmsStatus;
}

const SKIPPED: PollResult = {
  ran: false,
  advisories: 0,
  open: 0,
  gaps: 0,
  withdrawn: 0,
  mapping: "cached",
  adms: "disabled",
};

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class OutagePoller {
  private readonly advisories: AdvisorySource;
  private readonly mapping: PairMappingSource;
  private readonly store: OutageStore;
  private readonly adms: OutageSource | undefined;
  private readonly clock: Clock;
  private readonly logger: PollerLogger;
  private readonly owner: string;
  private readonly periods: readonly OutagePeriod[];
  private readonly intervalMs: number;
  private readonly retentionMs: number;
  private readonly mappingRefreshMs: number;
  private readonly admsMaxAgeMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private started: Promise<void> | null = null;

  constructor(options: OutagePollerOptions) {
    this.advisories = options.advisories;
    this.mapping = options.mapping;
    this.store = options.store;
    this.adms = options.adms;
    this.clock = options.clock ?? new SystemClock();
    this.logger = options.logger ?? console;
    this.owner = options.owner ?? crypto.randomUUID();
    this.periods = options.periods ?? ["this_week", "last_week"];
    this.intervalMs = options.intervalMs ?? 5 * MINUTE;
    this.retentionMs = options.retentionMs ?? 90 * DAY;
    this.mappingRefreshMs = options.mappingRefreshMs ?? DAY;
    this.admsMaxAgeMs = options.admsMaxAgeMs ?? HOUR;
  }

  start(): Promise<void> {
    if (this.started) return this.started;
    this.controller = new AbortController();
    this.started = this.loop();
    return this.started;
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    this.controller = null;
    this.started = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loop(): Promise<void> {
    const controller = this.controller;
    if (!controller || controller.signal.aborted) return;
    try {
      const result = await this.runOnce(controller.signal);
      if (result.ran) {
        this.logger.info(
          `poll: ${result.advisories} advisories, ${result.open} open, ${result.withdrawn} withdrawn, ${result.gaps} gaps, mapping ${result.mapping}, adms ${result.adms}`,
        );
      }
    } catch (error) {
      this.logger.error("poll failed", error);
    }
    if (controller.signal.aborted) return;
    this.timer = setTimeout(() => void this.loop(), this.intervalMs);
  }

  async runOnce(signal?: AbortSignal): Promise<PollResult> {
    const lockTtl = Math.max(this.intervalMs, MINUTE);
    if (!(await this.store.acquireLock(this.owner, lockTtl))) return SKIPPED;
    try {
      const now = this.clock.now();
      let gaps = 0;
      const recordGap = async (
        source: "advisories" | "mapping",
        reason: string,
      ) => {
        gaps += 1;
        await this.store.recordGap({ at: now, source, reason });
      };

      const { count: advisories, withdrawn } = await this.pollAdvisories(
        signal,
        recordGap,
      );
      const mapping = await this.pollMapping(now, signal, recordGap);
      const adms = await this.pollAdms(now, signal);
      await this.store.trim(new Date(now.getTime() - this.retentionMs));

      return {
        ran: true,
        advisories,
        open: (await this.store.listOpenAdvisories()).length,
        gaps,
        withdrawn,
        mapping,
        adms,
      };
    } finally {
      await this.store.releaseLock(this.owner);
    }
  }

  private async pollAdvisories(
    signal: AbortSignal | undefined,
    recordGap: (source: "advisories", reason: string) => Promise<void>,
  ): Promise<{ count: number; withdrawn: number }> {
    const results = await Promise.allSettled(
      this.periods.map((period) =>
        this.advisories.fetchAdvisories(period, signal),
      ),
    );
    const byKey = new Map<string, Advisory>();
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        await recordGap(
          "advisories",
          `${this.periods[index]}: ${describe(result.reason)}`,
        );
        continue;
      }
      for (const advisory of result.value) {
        byKey.set(`${advisory.kind}:${advisory.id}`, advisory);
      }
    }
    await this.store.upsertAdvisories([...byKey.values()]);
    const now = this.clock.now();
    const covered = this.periods
      .filter((_, index) => results[index].status === "fulfilled")
      .map((period) => periodRange(period, now).from.getTime());
    if (covered.length > 0) {
      await this.store.extendCoverage(new Date(Math.min(...covered)));
    }
    const withdrawn = results.every((result) => result.status === "fulfilled")
      ? await this.withdrawMissing(byKey)
      : 0;
    return { count: byKey.size, withdrawn };
  }

  private async withdrawMissing(
    seen: ReadonlyMap<string, Advisory>,
  ): Promise<number> {
    const open = await this.store.listOpenAdvisories();
    const gone = open.filter((a) => !seen.has(`${a.kind}:${a.id}`));
    await this.store.upsertAdvisories(
      gone.map((a) => ({ ...a, state: "withdrawn" as const })),
    );
    return gone.length;
  }

  private async pollMapping(
    now: Date,
    signal: AbortSignal | undefined,
    recordGap: (source: "mapping", reason: string) => Promise<void>,
  ): Promise<MappingStatus> {
    const cached = await this.store.loadPairs();
    if (
      cached &&
      now.getTime() - cached.refreshedAt.getTime() < this.mappingRefreshMs
    ) {
      return "cached";
    }
    try {
      const pairs = await this.mapping.fetchPairs(signal);
      await this.store.savePairs({ pairs, refreshedAt: now });
      return "refreshed";
    } catch (error) {
      await recordGap("mapping", describe(error));
      return "failed";
    }
  }

  private async pollAdms(
    now: Date,
    signal: AbortSignal | undefined,
  ): Promise<AdmsStatus> {
    if (!this.adms) return "disabled";
    let snapshot: AdmsSnapshot;
    try {
      snapshot = await this.adms.fetchSnapshot(signal);
    } catch (error) {
      this.logger.error("adms unavailable", error);
      return "unavailable";
    }
    const fresh =
      snapshot.updatedAt !== null &&
      now.getTime() - snapshot.updatedAt.getTime() <= this.admsMaxAgeMs;
    if (!fresh) return "stale";
    await this.store.saveSnapshot(snapshot);
    return "fresh";
  }
}
