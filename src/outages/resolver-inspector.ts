import type { PlacedBy } from "../components/area-overlay.ts";
import type { AreaResolution } from "../resolver/area-types.ts";
import { getActiveLlm } from "../resolver/llm-client.ts";
import { mergeResolutions } from "../resolver/merge.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { resolveArea } from "../resolver/resolver.ts";
import { SystemClock } from "./adms/clock.ts";
import { normalizeFeederId } from "./adms/feeder.ts";
import type { Clock } from "./adms/types.ts";
import type { Advisory, AdvisoryKind } from "./advisory/types.ts";
import { fallbackTask } from "./area-fallback.ts";
import { matchAdvisory, ReferenceCache } from "./areas/reach.ts";
import { periodRange } from "./periods.ts";
import { gateAiResolution } from "./placement.ts";
import type { OutageStore, PairSet } from "./store/types.ts";
import type { OutagePeriod } from "./types.ts";

const EMPTY: AreaResolution = { municipalities: [], unresolved: [] };

export class ResolverInspector {
  private readonly reference = new ReferenceCache();

  constructor(
    private readonly options: {
      store: OutageStore;
      resolve?: typeof resolveArea;
      clock?: Clock;
    },
  ) {}

  async inspect(period: OutagePeriod) {
    const { store, clock = new SystemClock() } = this.options;
    const [advisories, pairSet] = await Promise.all([
      store.listAdvisories(periodRange(period, clock.now())),
      store.loadPairs(),
    ]);
    const steps = advisories.map((a) => this.steps(a, pairSet));
    const saved = await store.loadResolutions(
      steps.flatMap(({ task }) => (task ? [task.key] : [])),
    );
    const notices = steps.map((step) => {
      const answer = step.task ? saved.get(step.task.key) : undefined;
      const gate = answer ? gateAiResolution(answer.resolution) : null;
      const merged = gate
        ? mergeResolutions(step.rules?.resolution ?? EMPTY, {
            ...gate.accepted,
            unresolved: [...gate.accepted.unresolved, ...gate.held],
          })
        : null;
      const placedBy: PlacedBy | "nothing" = step.rules?.complete
        ? "rules"
        : merged?.municipalities.length
          ? "ai"
          : step.feederMapped
            ? "feeder"
            : "nothing";
      return {
        ...step,
        saved: answer ?? null,
        merged,
        placedBy,
        heldForReview: gate?.held ?? [],
      };
    });
    notices.sort(
      (a, b) =>
        (b.advisory.startsAt?.getTime() ?? 0) -
        (a.advisory.startsAt?.getTime() ?? 0),
    );
    return { pairsRefreshedAt: pairSet?.refreshedAt ?? null, notices };
  }

  async try(input: {
    text: string;
    feeder?: string;
    kind?: AdvisoryKind;
    ask?: boolean;
    model?: string;
  }) {
    const { store } = this.options;
    const pairSet = await store.loadPairs();
    const feederRaw = input.feeder?.trim() ?? "";
    const step = this.steps(
      {
        id: 0,
        kind: input.kind ?? "unscheduled",
        state: "ongoing",
        feederRaw,
        feeder: feederRaw ? (normalizeFeederId(feederRaw) ?? feederRaw) : null,
        area: input.text,
        reason: "",
        consumers: null,
        startsAt: null,
        endsAt: null,
        timesConsistent: true,
      },
      pairSet,
    );
    const { task, rules } = step;
    const saved = task
      ? ((await store.loadResolutions([task.key])).get(task.key) ?? null)
      : null;
    const ai =
      input.ask && task
        ? await this.ask(task, rules?.resolution ?? EMPTY, pairSet, input.model)
        : null;
    return { ...step, saved, ai };
  }

  /** The gazetteer the resolver is given, from the stored pairs. */
  async gazetteer() {
    const pairSet = await this.options.store.loadPairs();
    return this.reference.get(pairSet).matcher.gazetteer();
  }

  private steps(advisory: Advisory, pairSet: PairSet | null) {
    const reference = this.reference.get(pairSet);
    const match = matchAdvisory(reference, advisory);
    return {
      advisory,
      /** The area key, also for notices the rules read fully (golden records use it). */
      key: resolutionKey(advisory.area, advisory.feeder),
      feederMapped:
        !!advisory.feeder && reference.mappedFeeders.has(advisory.feeder),
      rules: match && {
        complete: match.complete,
        unread: match.unexplained,
        resolution: match.resolution,
      },
      task: fallbackTask(advisory, pairSet, this.reference),
    };
  }

  private async ask(
    task: NonNullable<ReturnType<typeof fallbackTask>>,
    rules: AreaResolution,
    pairSet: PairSet | null,
    model?: string,
  ) {
    const { resolve } = this.options;
    const active = getActiveLlm(model).model;
    if (!resolve)
      return { ok: false as const, model: active, error: "AI is off" };
    const gazetteer = this.reference.get(pairSet).matcher.gazetteer();
    try {
      const answer = await resolve(task, gazetteer, { model });
      const checked = answer.resolution;
      const gate = gateAiResolution(checked);
      const merged = mergeResolutions(rules, {
        ...gate.accepted,
        unresolved: [...gate.accepted.unresolved, ...gate.held],
      });
      return {
        ok: true as const,
        model: active,
        checked,
        merged,
        heldForReview: gate.held,
        answered: answer.answered,
        failures: answer.failures,
        metrics: answer.metrics,
        durationMs: answer.durationMs,
      };
    } catch (error) {
      return {
        ok: false as const,
        model: active,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export type InspectReport = Awaited<ReturnType<ResolverInspector["inspect"]>>;
export type InspectedNotice = InspectReport["notices"][number];
export type TryReport = Awaited<ReturnType<ResolverInspector["try"]>>;
