import { Cron } from "croner";
import { SystemClock } from "./adms/clock.ts";
import type { Clock, PairMappingSource } from "./adms/types.ts";
import { advisoryContentKey, dedupeAdvisories } from "./advisory/dedupe.ts";
import type { Advisory, AdvisorySource } from "./advisory/types.ts";
import type { FallbackResult } from "./area-fallback.ts";
import type { CauseResult } from "./cause-classifier.ts";
import { periodRange } from "./periods.ts";
import { diffAdvisories } from "./store/diff.ts";
import { advisoryKey } from "./store/rules.ts";
import type { AdvisoryKey, OutageStore, PairSet } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";
import { DEFAULT_UTILITY_ID } from "./utilities.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface PollerLogger {
  info(message: string): void;
  error(message: string, error?: unknown): void;
}

/**
 * Runs in the background after each poll on the advisories just fetched, e.g.
 * the area AI, so slow model calls never hold up a poll or a page load.
 */
export interface AreaStep {
  run(
    advisories: readonly Advisory[],
    pairSet: PairSet | null,
  ): Promise<FallbackResult>;
}

/** Like `AreaStep`, for sorting cause wordings into categories. */
export interface CauseStep {
  run(): Promise<CauseResult>;
}

export interface OutagePollerOptions {
  advisories: AdvisorySource;
  mapping?: PairMappingSource;
  store: OutageStore;
  areas?: AreaStep;
  causes?: CauseStep;
  clock?: Clock;
  logger?: PollerLogger;
  periods?: readonly OutagePeriod[];
  utilityId?: string;
  schedule?: string;
  intervalMs?: number;
  mappingRefreshMs?: number;
  /** Never poll: no fetches, no area AI; the store is served as it stands. */
  frozen?: boolean;
}

export type MappingStatus = "cached" | "refreshed" | "failed";

export interface PollResult {
  ran: boolean;
  advisories: number;
  open: number;
  gaps: number;
  withdrawn: number;
  mapping: MappingStatus;
  fetched: readonly Advisory[];
  changed: readonly Advisory[];
}

const SKIPPED: PollResult = {
  ran: false,
  advisories: 0,
  open: 0,
  gaps: 0,
  withdrawn: 0,
  mapping: "cached",
  fetched: [],
  changed: [],
};

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class OutagePoller {
  private readonly advisories: AdvisorySource;
  private readonly mapping: PairMappingSource | undefined;
  private readonly store: OutageStore;
  private readonly areas: AreaStep | undefined;
  private areasRunning: Promise<void> | null = null;
  private readonly causes: CauseStep | undefined;
  private causesRunning: Promise<void> | null = null;
  private readonly clock: Clock;
  private readonly logger: PollerLogger;
  private readonly periods: readonly OutagePeriod[];
  private readonly utilityId: string;
  private readonly intervalMs: number | undefined;
  private readonly schedule: string | undefined;
  private readonly mappingRefreshMs: number;
  private readonly frozen: boolean;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cron: Cron | null = null;
  private controller: AbortController | null = null;
  private started: Promise<void> | null = null;
  private polling = false;

  constructor(options: OutagePollerOptions) {
    this.advisories = options.advisories;
    this.mapping = options.mapping;
    this.store = options.store;
    this.areas = options.areas;
    this.causes = options.causes;
    this.clock = options.clock ?? new SystemClock();
    this.logger = options.logger ?? console;
    this.periods = options.periods ?? ["this_week", "last_week"];
    this.utilityId = options.utilityId ?? DEFAULT_UTILITY_ID;
    this.intervalMs = options.intervalMs;
    this.schedule =
      options.schedule ??
      (options.intervalMs === undefined ? "*/5 * * * *" : undefined);
    this.mappingRefreshMs = options.mappingRefreshMs ?? DAY;
    this.frozen = options.frozen ?? false;
  }

  start(): Promise<void> {
    if (this.started) return this.started;
    if (this.frozen) {
      this.logger.info("poll: feed is frozen, not polling");
      this.started = Promise.resolve();
      return this.started;
    }
    this.controller = new AbortController();
    this.started =
      this.schedule === undefined ? this.loop() : this.startScheduled();
    return this.started;
  }

  async stop(): Promise<void> {
    this.cron?.stop();
    this.cron = null;
    this.controller?.abort();
    this.controller = null;
    this.started = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async startScheduled(): Promise<void> {
    const controller = this.controller;
    const schedule = this.schedule;
    if (!controller || !schedule || controller.signal.aborted) return;
    await this.runScheduled();
    if (controller.signal.aborted) return;
    this.cron = new Cron(
      schedule,
      { timezone: "Asia/Manila", protect: true },
      () => this.runScheduled(),
    );
  }

  private async runScheduled(): Promise<void> {
    const controller = this.controller;
    if (!controller || controller.signal.aborted) return;
    try {
      const result = await this.runOnce(controller.signal);
      if (result.ran) {
        this.logger.info(
          `poll: ${result.advisories} advisories, ${result.open} open, ${result.withdrawn} withdrawn, ${result.gaps} gaps, mapping ${result.mapping}`,
        );
      }
    } catch (error) {
      this.logger.error("poll failed", error);
    }
  }

  private async loop(): Promise<void> {
    const controller = this.controller;
    if (!controller || controller.signal.aborted) return;
    await this.runScheduled();
    if (controller.signal.aborted) return;
    this.timer = setTimeout(
      () => void this.loop(),
      this.intervalMs ?? 5 * MINUTE,
    );
  }

  async runOnce(signal?: AbortSignal): Promise<PollResult> {
    // One poll at a time: a poll that finds the last one still running is skipped.
    if (this.polling) return SKIPPED;
    this.polling = true;
    try {
      const now = this.clock.now();
      let gaps = 0;
      const recordGap = async (
        source: "advisories" | "mapping",
        reason: string,
      ) => {
        gaps += 1;
        try {
          await this.store.recordGap({
            at: now,
            source,
            reason,
            utilityId: this.utilityId,
          });
        } catch (error) {
          this.logger.error(`poll: failed to record ${source} gap`, error);
        }
      };

      const { fetched, changed, withdrawn, open } = await this.pollAdvisories(
        signal,
        recordGap,
      );
      const mapping = await this.pollMapping(now, signal, recordGap);
      this.startAreas(fetched);
      this.startCauses(fetched.length);

      return {
        ran: true,
        advisories: fetched.length,
        open:
          open ?? (await this.store.listOpenAdvisories(this.utilityId)).length,
        gaps,
        withdrawn,
        mapping,
        fetched,
        changed,
      };
    } finally {
      this.polling = false;
    }
  }

  private async pollAdvisories(
    signal: AbortSignal | undefined,
    recordGap: (source: "advisories", reason: string) => Promise<void>,
  ): Promise<{
    fetched: Advisory[];
    changed: Advisory[];
    withdrawn: number;
    open: number | undefined;
  }> {
    const results = await Promise.allSettled(
      this.periods.map((period) =>
        this.advisories.fetchAdvisories(period, signal),
      ),
    );
    const rawByKey = new Map<string, Advisory>();
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        await recordGap(
          "advisories",
          `${this.periods[index]}: ${describe(result.reason)}`,
        );
        continue;
      }
      for (const advisory of result.value) {
        const tagged = { ...advisory, utilityId: this.utilityId };
        rawByKey.set(advisoryKey(tagged), tagged);
      }
    }
    const now = this.clock.now();
    const raw = [...rawByKey.values()];
    const existingByKey = await this.store.loadAdvisoriesByKeys(
      raw.map((advisory) => ({
        utilityId: this.utilityId,
        kind: advisory.kind,
        id: advisory.id,
      })),
    );
    const existingAll = new Map<string, Advisory>();
    for (const advisory of existingByKey) {
      existingAll.set(advisoryKey(advisory), advisory);
    }
    if (raw.length > 0) {
      const spans = raw.map((advisory) => {
        const start = (advisory.startsAt ?? now).getTime();
        const end = (advisory.endsAt ?? now).getTime();
        // A future advisory with no end can start after now; its effective end
        // is its start, so the union of spans still covers it.
        return { start, end: Math.max(end, start) };
      });
      const from = Math.min(...spans.map((span) => span.start));
      const to = Math.max(...spans.map((span) => span.end));
      const existingInSpan = await this.store.listAdvisories(
        { from: new Date(from), to: new Date(to) },
        this.utilityId,
      );
      for (const advisory of existingInSpan) {
        existingAll.set(advisoryKey(advisory), advisory);
      }
    }
    const existing = [...existingAll.values()];
    const chosen = dedupeAdvisories(raw, new Set(existing.map(advisoryKey)));
    const chosenKeys = new Set(chosen.map(advisoryKey));
    const chosenContent = new Set(chosen.map(advisoryContentKey));
    const existingForChosen = existing.filter((advisory) =>
      chosenKeys.has(advisoryKey(advisory)),
    );
    const changed = diffAdvisories(chosen, existingForChosen);
    if (changed.length > 0) {
      await this.store.upsertAdvisories(changed);
    }
    const redundant = existing.filter(
      (advisory) =>
        !chosenKeys.has(advisoryKey(advisory)) &&
        chosenContent.has(advisoryContentKey(advisory)),
    );
    if (redundant.length > 0) {
      // Write the canonical rows before removing stale duplicates so a failed
      // delete never leaves the store without the current advisory.
      await this.store.deleteAdvisories(
        redundant.map(
          (advisory): AdvisoryKey => ({
            utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
            kind: advisory.kind,
            id: advisory.id,
          }),
        ),
      );
    }
    const covered = this.periods
      .filter((_, index) => results[index].status === "fulfilled")
      .map((period) => periodRange(period, now).from.getTime());
    if (covered.length > 0) {
      await this.store.extendCoverage(
        new Date(Math.min(...covered)),
        this.utilityId,
      );
    }
    const byKey = new Map(
      chosen.map((advisory) => [advisoryKey(advisory), advisory]),
    );
    const withdrawal = results.every((result) => result.status === "fulfilled")
      ? await this.withdrawMissing(byKey)
      : null;
    const withdrawn = withdrawal?.gone ?? [];
    return {
      fetched: chosen,
      changed: [...changed, ...withdrawn],
      withdrawn: withdrawn.length,
      open: withdrawal?.open,
    };
  }

  /** Waits for a background area step, if one is running. */
  async areasSettled(): Promise<void> {
    await this.areasRunning;
  }

  private startAreas(fetched: readonly Advisory[]): void {
    // One at a time: a poll that finds the last run still going skips it.
    if (!this.areas || fetched.length === 0 || this.areasRunning) return;
    const areas = this.areas;
    this.areasRunning = (async () => {
      try {
        this.logAreas(await areas.run(fetched, await this.store.loadPairs()));
      } catch (error) {
        this.logger.error("area AI failed", error);
      } finally {
        this.areasRunning = null;
      }
    })();
  }

  /** Waits for a background cause step, if one is running. */
  async causesSettled(): Promise<void> {
    await this.causesRunning;
  }

  private startCauses(fetched: number): void {
    if (!this.causes || fetched === 0 || this.causesRunning) return;
    const causes = this.causes;
    this.causesRunning = (async () => {
      try {
        const r = await causes.run();
        if (r.sorted + r.failed > 0) {
          this.logger.info(
            `cause AI: ${r.pending} unsorted wordings, ${r.sorted} sorted now, ${r.failed} failed`,
          );
        }
      } catch (error) {
        this.logger.error("cause AI failed", error);
      } finally {
        this.causesRunning = null;
      }
    })();
  }

  private logAreas(result: FallbackResult): void {
    if (result.resolved + result.failed === 0) return;
    this.logger.info(
      `area AI: ${result.unread} unread notices, ${result.saved} already answered, ${result.resolved} answered now, ${result.failed} failed`,
    );
  }

  private async withdrawMissing(
    seen: ReadonlyMap<string, Advisory>,
  ): Promise<{ gone: Advisory[]; open: number }> {
    const open = await this.store.listOpenAdvisories(this.utilityId);
    const gone = open
      .filter((a) => !seen.has(`${this.utilityId}:${a.kind}:${a.id}`))
      .map((a) => ({ ...a, state: "withdrawn" as const }));
    if (gone.length > 0) await this.store.upsertAdvisories(gone);
    return { gone, open: open.length - gone.length };
  }

  private async pollMapping(
    now: Date,
    signal: AbortSignal | undefined,
    recordGap: (source: "mapping", reason: string) => Promise<void>,
  ): Promise<MappingStatus> {
    const mapping = this.mapping;
    if (!mapping) return "cached";
    const cached = await this.store.loadPairs();
    if (
      cached &&
      now.getTime() - cached.refreshedAt.getTime() < this.mappingRefreshMs
    ) {
      return "cached";
    }
    try {
      const pairs = await mapping.fetchPairs(signal);
      await this.store.savePairs({ pairs, refreshedAt: now });
      return "refreshed";
    } catch (error) {
      await recordGap("mapping", describe(error));
      return "failed";
    }
  }
}
