import type { Advisory } from "../advisory/types.ts";
import type { Gap, PairSet, SavedResolution } from "./types.ts";

const toDate = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

export const encodeAdvisory = (advisory: Advisory) => JSON.stringify(advisory);

export function decodeAdvisory(json: string): Advisory {
  const raw = JSON.parse(json) as Omit<
    Advisory,
    "startsAt" | "endsAt" | "restoredAheadAt"
  > & {
    startsAt: string | null;
    endsAt: string | null;
    restoredAheadAt?: string;
  };
  const { restoredAheadAt, ...rest } = raw;
  return {
    ...rest,
    startsAt: toDate(raw.startsAt),
    endsAt: toDate(raw.endsAt),
    ...(restoredAheadAt ? { restoredAheadAt: new Date(restoredAheadAt) } : {}),
  };
}

export const encodePairSet = (set: PairSet) => JSON.stringify(set);

export function decodePairSet(json: string): PairSet {
  const raw = JSON.parse(json) as PairSet & { refreshedAt: string };
  return { ...raw, refreshedAt: new Date(raw.refreshedAt) };
}

export const encodeGap = (gap: Gap) => JSON.stringify(gap);

export function decodeGap(json: string): Gap {
  const raw = JSON.parse(json) as Gap & { at: string };
  return { ...raw, at: new Date(raw.at) };
}

export const encodeResolution = (saved: SavedResolution) =>
  JSON.stringify(saved);

export function decodeResolution(json: string): SavedResolution {
  const raw = JSON.parse(json) as SavedResolution & { resolvedAt: string };
  return { ...raw, resolvedAt: new Date(raw.resolvedAt) };
}
