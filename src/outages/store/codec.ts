import type { Advisory } from "../advisory/types.ts";
import { DEFAULT_UTILITY_ID } from "../utilities.ts";
import type { SavedPlacement, SavedResolution } from "./types.ts";

const toDate = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

export const encodeAdvisory = (advisory: Advisory) =>
  JSON.stringify({
    ...advisory,
    utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
  });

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
    utilityId: rest.utilityId ?? DEFAULT_UTILITY_ID,
    startsAt: toDate(raw.startsAt),
    endsAt: toDate(raw.endsAt),
    ...(restoredAheadAt ? { restoredAheadAt: new Date(restoredAheadAt) } : {}),
  };
}

export const encodeResolution = (saved: SavedResolution) =>
  JSON.stringify(saved);

export function decodeResolution(json: string): SavedResolution {
  const raw = JSON.parse(json) as SavedResolution & { resolvedAt: string };
  return { ...raw, resolvedAt: new Date(raw.resolvedAt) };
}

export function placementKey(
  utilityId: string,
  kind: Advisory["kind"],
  id: number,
): string {
  return `${utilityId}:${kind}:${id}`;
}

export const encodePlacement = (placement: SavedPlacement) =>
  JSON.stringify(placement);

export function decodePlacement(json: string): SavedPlacement {
  const raw = JSON.parse(json) as SavedPlacement & { updatedAt: string };
  return { ...raw, updatedAt: new Date(raw.updatedAt) };
}
