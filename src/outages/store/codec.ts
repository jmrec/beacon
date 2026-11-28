import type { AdmsSnapshot } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";
import type { Gap, PairSet } from "./types.ts";

const toDate = (value: string | null): Date | null =>
  value === null ? null : new Date(value);

export const encodeAdvisory = (advisory: Advisory) => JSON.stringify(advisory);

export function decodeAdvisory(json: string): Advisory {
  const raw = JSON.parse(json) as Advisory & {
    startsAt: string | null;
    endsAt: string | null;
  };
  return { ...raw, startsAt: toDate(raw.startsAt), endsAt: toDate(raw.endsAt) };
}

export const encodeSnapshot = (snapshot: AdmsSnapshot) =>
  JSON.stringify(snapshot);

export function decodeSnapshot(json: string): AdmsSnapshot {
  const raw = JSON.parse(json) as AdmsSnapshot & {
    fetchedAt: string;
    updatedAt: string | null;
  };
  return {
    ...raw,
    fetchedAt: new Date(raw.fetchedAt),
    updatedAt: toDate(raw.updatedAt),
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
