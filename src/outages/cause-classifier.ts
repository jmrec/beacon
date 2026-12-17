import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import { CAUSE_IDS, normalizeCause } from "./causes.ts";
import type { OutageStore } from "./store/types.ts";

const RETRY_AFTER_MS = 60 * 60_000;

export type ClassifyCauses = (texts: readonly string[]) => Promise<string[]>;

export interface CauseResult {
  /** Distinct unscheduled wordings with no saved category. */
  pending: number;
  sorted: number;
  failed: number;
}

/**
 * After a poll, sort cause wordings that have no saved category. A wording
 * that fails (or gets an answer outside the list) stays unsaved and is tried
 * again on a later poll.
 */
export class CauseClassifier {
  private readonly clock: Clock;
  // In memory: a restart retrying everything is fine.
  private readonly failedAt = new Map<string, number>();

  constructor(
    private readonly options: {
      store: OutageStore;
      classify: ClassifyCauses;
      model: string;
      clock?: Clock;
      logger?: Pick<Console, "error">;
      /** Most wordings sent in one poll; the rest wait for the next. */
      maxPerRun: number;
      batchSize?: number;
    },
  ) {
    this.clock = options.clock ?? new SystemClock();
  }

  async run(): Promise<CauseResult> {
    const { store, classify, model, maxPerRun } = this.options;
    const batchSize = this.options.batchSize ?? 20;
    const saved = await store.loadCauses();
    const advisories = await store.listAdvisories({
      from: new Date(0),
      to: this.clock.now(),
    });
    const pending = new Map<string, string>();
    // Newest first: they are the ones people are looking at.
    for (const a of advisories
      .filter((a) => a.kind === "unscheduled")
      .sort(
        (a, b) => (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0),
      )) {
      const { key, label } = normalizeCause(a.reason);
      if (key !== "unknown" && !saved.has(key) && !pending.has(key)) {
        pending.set(key, label);
      }
    }
    const result: CauseResult = { pending: pending.size, sorted: 0, failed: 0 };
    // Back off failures so junk wordings cannot fill every run and starve older ones.
    const now = this.clock.now().getTime();
    const due = [...pending]
      .filter(
        ([key]) =>
          now - (this.failedAt.get(key) ?? -Infinity) >= RETRY_AFTER_MS,
      )
      .slice(0, maxPerRun);

    for (let i = 0; i < due.length; i += batchSize) {
      const batch = due.slice(i, i + batchSize);
      try {
        const answers = await classify(batch.map(([, text]) => text));
        const good = batch.flatMap(([key], j) =>
          (CAUSE_IDS as readonly string[]).includes(answers[j])
            ? [
                {
                  key,
                  category: answers[j],
                  model,
                  classifiedAt: this.clock.now(),
                },
              ]
            : [],
        );
        await store.saveCauses(good);
        const sortedKeys = new Set(good.map((g) => g.key));
        for (const [key] of batch) {
          if (sortedKeys.has(key)) this.failedAt.delete(key);
          else this.failedAt.set(key, now);
        }
        result.sorted += good.length;
        result.failed += batch.length - good.length;
      } catch (error) {
        result.failed += batch.length;
        for (const [key] of batch) this.failedAt.set(key, now);
        (this.options.logger ?? console).error("cause AI: batch failed", error);
      }
    }
    return result;
  }
}
