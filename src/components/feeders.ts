import { useQuery } from "@tanstack/react-query";
import { listUptimeBarangays } from "#/outages/outage.functions.ts";
import { feederLabel } from "#/outages/uptime-format.ts";
import { areaLevelOf } from "./sheet.ts";

export const FEEDER_CAVEAT =
  "A feeder may serve only part of a barangay, so an outage on it may not reach every street.";

export interface MappedBarangay {
  id: number;
  name: string;
  benecoName: string;
  municipality: string;
  pcode?: string;
  feeders: string[];
}

export interface FeederCoverage {
  id: string;
  label: string;
  barangays: MappedBarangay[];
  municipalities: string[];
  // Only barangays with a boundary.
  pcodes: string[];
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name);

export function feederCoverage(
  barangays: readonly MappedBarangay[],
): FeederCoverage[] {
  const map = new Map<string, MappedBarangay[]>();
  for (const barangay of barangays) {
    for (const feeder of barangay.feeders) {
      map.set(feeder, [...(map.get(feeder) ?? []), barangay]);
    }
  }
  return [...map.entries()]
    .map(([id, list]) => {
      const sorted = [...list].sort(byName);
      return {
        id,
        label: feederLabel(id),
        barangays: sorted,
        municipalities: [...new Set(sorted.map((b) => b.municipality))].sort(),
        pcodes: sorted.flatMap((b) =>
          b.pcode && areaLevelOf(b.pcode) === "barangay" ? [b.pcode] : [],
        ),
      };
    })
    .sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { numeric: true }),
    );
}

export function mappedBarangaysQueryOptions(utilityId?: string) {
  const selected = utilityId || undefined;
  return {
    queryKey: ["uptime-barangays", selected] as const,
    queryFn: async () =>
      selected ? listUptimeBarangays({ data: { utilityId: selected } }) : [],
    enabled: Boolean(selected),
    staleTime: 60 * 60 * 1000,
  };
}

export function useMappedBarangays(utilityId?: string) {
  return useQuery(mappedBarangaysQueryOptions(utilityId));
}
