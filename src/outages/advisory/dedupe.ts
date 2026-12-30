import { advisoryKey } from "../store/rules.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import { normalizeArea } from "./link.ts";
import type { Advisory } from "./types.ts";

const normalizeText = (value: string | null | undefined) =>
  normalizeArea(value ?? "");

export function advisoryContentKey(advisory: Advisory): string {
  const feeder = advisory.feeder ? advisory.feeder : advisory.feederRaw;
  // State is part of the identity: a scheduled, cancelled, ongoing, or
  // withdrawn row describes a different lifecycle and must never be merged
  // or cleaned up as a duplicate of another state.
  return JSON.stringify([
    advisory.utilityId ?? DEFAULT_UTILITY_ID,
    advisory.kind,
    advisory.state,
    normalizeText(advisory.area),
    normalizeText(advisory.reason),
    normalizeText(feeder),
    advisory.startsAt?.getTime() ?? null,
    advisory.endsAt?.getTime() ?? null,
  ]);
}

/** True when `a` should represent the group instead of `b`. */
function precedes(
  a: Advisory,
  b: Advisory,
  preferredKeys: ReadonlySet<string>,
): boolean {
  const aPreferred = preferredKeys.has(advisoryKey(a));
  const bPreferred = preferredKeys.has(advisoryKey(b));
  if (aPreferred !== bPreferred) return aPreferred;
  const aWithdrawn = a.state === "withdrawn";
  const bWithdrawn = b.state === "withdrawn";
  if (aWithdrawn !== bWithdrawn) return !aWithdrawn;
  if (a.id !== b.id) return a.id < b.id;
  return JSON.stringify(a) < JSON.stringify(b);
}

export function dedupeAdvisories(
  advisories: readonly Advisory[],
  preferredKeys?: ReadonlySet<string>,
): Advisory[] {
  const preferred = preferredKeys ?? new Set<string>();
  const winners = new Map<string, { advisory: Advisory; index: number }>();
  for (let index = 0; index < advisories.length; index += 1) {
    const advisory = advisories[index];
    const key = advisoryContentKey(advisory);
    const current = winners.get(key);
    if (
      current === undefined ||
      precedes(advisory, current.advisory, preferred)
    ) {
      winners.set(key, { advisory, index });
    }
  }
  return [...winners.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ advisory }) => advisory);
}
