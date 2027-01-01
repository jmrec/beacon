import { useQuery } from "@tanstack/react-query";
import type { UtilityGeoData } from "#/outages/geo-bundle.ts";
import { getUtilityGeo } from "#/outages/outage.functions.ts";

const EMPTY_GEO: UtilityGeoData = {
  bounds: {},
  cityNames: {},
  provinceNames: {},
  barangaysByCity: {},
};

export function utilityGeoQueryOptions(utilityId?: string) {
  const selected = utilityId || undefined;
  return {
    queryKey: ["utility-geo", selected] as const,
    queryFn: async (): Promise<UtilityGeoData> =>
      selected ? getUtilityGeo({ data: { utilityId: selected } }) : EMPTY_GEO,
    enabled: Boolean(selected),
    staleTime: 60 * 60_000,
    gcTime: 24 * 60 * 60_000,
  };
}

export function useUtilityGeo(utilityId?: string) {
  return useQuery<UtilityGeoData>(utilityGeoQueryOptions(utilityId));
}
