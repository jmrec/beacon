import type { AreaTask } from "../resolver/area-types.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { ResolveSingleResult } from "../resolver/resolver.ts";
import { SystemClock } from "./adms/clock.ts";
import type { Clock } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import type { Gazetteer } from "./areas/matcher.ts";
import { matchAdvisory, ReferenceCache } from "./areas/reach.ts";
import { normalizePlace } from "./areas/text.ts";
import type { PairSet, ResolutionStore } from "./store/types.ts";

const HOUR = 3_600_000;

export type ResolveArea = (
  task: AreaTask,
  gazetteer: Gazetteer,
) => Promise<ResolveSingleResult>;

export interface AreaFallbackOptions {
  store: ResolutionStore;
  resolve: ResolveArea;
  provider: string;
  model: string;
  clock?: Clock;
  logger?: Pick<Console, "info" | "error">;
  /** Most notices sent to the AI in one poll; the rest wait for the next. */
  maxPerRun?: number;
  concurrency?: number;
  /** How long a failed notice waits before it is tried again. */
  retryAfterMs?: number;
}

export interface FallbackResult {
  /** Notices the rules could not fully read. */
  unread: number;
  /** Of those, how many already had a saved answer. */
  saved: number;
  resolved: number;
  failed: number;
}

/** A notice the rules could not fully read, as the AI would be asked about it. */
export function fallbackTask(
  advisory: Advisory,
  pairSet: PairSet | null,
  reference = new ReferenceCache(),
): AreaTask | null {
  if (!advisory.area.trim()) return null;
  const match = matchAdvisory(reference.get(pairSet), advisory);
  if (match?.complete) return null;
  return {
    key: resolutionKey(advisory.area, advisory.feeder),
    kind: advisory.kind,
    outageId: advisory.id,
    text: advisory.area,
    feeder: advisory.feeder ?? undefined,
    ...(match?.unexplained.length ? { unread: match.unexplained } : {}),
  };
}

/**
 * After a poll, ask the AI about notices the rules could not fully read, and
 * save each checked answer under its area key so a text is only sent once.
 */
export class AreaFallback {
  private readonly store: ResolutionStore;
  private readonly resolve: ResolveArea;
  private readonly provider: string;
  private readonly model: string;
  private readonly clock: Clock;
  private readonly logger: Pick<Console, "info" | "error">;
  private readonly maxPerRun: number;
  private readonly concurrency: number;
  private readonly retryAfterMs: number;
  private readonly reference = new ReferenceCache();
  private readonly failedAt = new Map<string, number>();
  private rematchedVersion: string | null = null;

  constructor(options: AreaFallbackOptions) {
    this.store = options.store;
    this.resolve = options.resolve;
    this.provider = options.provider;
    this.model = options.model;
    this.clock = options.clock ?? new SystemClock();
    this.logger = options.logger ?? console;
    this.maxPerRun = options.maxPerRun ?? 20;
    this.concurrency = options.concurrency ?? 3;
    this.retryAfterMs = options.retryAfterMs ?? HOUR;
  }

  /**
   * When the gazetteer changes, drop from each saved answer the names the code
   * matcher now reads. No AI call; once per version per process.
   */
  private async rematch(
    advisories: readonly Advisory[],
    pairSet: PairSet | null,
  ): Promise<void> {
    const reference = this.reference.get(pairSet);
    const version = reference.matcher.version();
    if (version === this.rematchedVersion) return;
    const byKey = new Map<string, Advisory>();
    for (const advisory of advisories) {
      if (advisory.area.trim()) {
        byKey.set(resolutionKey(advisory.area, advisory.feeder), advisory);
      }
    }
    const saved = await this.store.loadResolutions([...byKey.keys()]);
    for (const [key, row] of saved) {
      if (row.gazetteerVersion === version) continue;
      if (row.resolution.unresolved.length === 0) continue;
      const match = matchAdvisory(reference, byKey.get(key) as Advisory);
      // A notice the matcher is not tried on cannot have changed.
      if (!match) continue;
      const unread = new Set(match.unexplained.map(normalizePlace));
      await this.store.saveResolution({
        ...row,
        resolution: {
          ...row.resolution,
          unresolved: row.resolution.unresolved.filter((name) =>
            unread.has(normalizePlace(name)),
          ),
        },
        gazetteerVersion: version,
      });
    }
    this.rematchedVersion = version;
  }

  async run(
    advisories: readonly Advisory[],
    pairSet: PairSet | null,
  ): Promise<FallbackResult> {
    await this.rematch(advisories, pairSet);
    const tasks = new Map<string, AreaTask & { startsAt: number }>();
    for (const advisory of advisories) {
      const task = fallbackTask(advisory, pairSet, this.reference);
      if (!task || tasks.has(task.key)) continue;
      tasks.set(task.key, {
        ...task,
        startsAt: advisory.startsAt?.getTime() ?? 0,
      });
    }
    const saved = await this.store.loadResolutions([...tasks.keys()]);
    const now = this.clock.now().getTime();
    const due = [...tasks.values()]
      .filter((task) => !saved.has(task.key))
      .filter((task) => {
        const failed = this.failedAt.get(task.key);
        return failed === undefined || now - failed >= this.retryAfterMs;
      })
      // Newest first: they are the ones people are looking at.
      .sort((a, b) => b.startsAt - a.startsAt)
      .slice(0, this.maxPerRun);

    const result: FallbackResult = {
      unread: tasks.size,
      saved: saved.size,
      resolved: 0,
      failed: 0,
    };
    if (due.length === 0) return result;

    const { matcher } = this.reference.get(pairSet);
    const gazetteer = matcher.gazetteer();
    const gazetteerVersion = matcher.version();
    let cursor = 0;
    const worker = async () => {
      while (cursor < due.length) {
        const task = due[cursor++];
        try {
          const answer = await this.resolve(task, gazetteer);
          await this.store.saveResolution({
            key: task.key,
            resolution: answer.resolution,
            provider: this.provider,
            model: this.model,
            attempts: answer.metrics.attempts,
            tokens: answer.metrics.tokens,
            cost: answer.metrics.cost,
            durationMs: answer.durationMs,
            resolvedAt: this.clock.now(),
            gazetteerVersion,
          });
          this.failedAt.delete(task.key);
          result.resolved += 1;
        } catch (error) {
          this.failedAt.set(task.key, this.clock.now().getTime());
          result.failed += 1;
          this.logger.error(
            `area AI: ${task.kind} ${task.outageId} failed`,
            error,
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, due.length) }, worker),
    );
    return result;
  }
}
