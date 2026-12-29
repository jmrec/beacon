import { useQuery } from "@tanstack/react-query";
import type { UtilityGeoData } from "#/outages/geo-bundle.ts";
import { getUtilityGeo } from "#/outages/outage.functions.ts";

export function useUtilityGeo(utilityId: string) {
  return useQuery<UtilityGeoData>({
    queryKey: ["utility-geo", utilityId],
    queryFn: () => getUtilityGeo({ data: { utilityId } }),
    staleTime: 60 * 60_000,
    gcTime: 24 * 60 * 60_000,
  });
}
