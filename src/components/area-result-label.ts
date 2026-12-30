import type { AreaSearchResult } from "#/outages/area-search.ts";

type AreaLike = Pick<AreaSearchResult, "level" | "labels">;

/** Short kind shown at the end of a search result row. */
export function areaKindLabel(area: AreaLike): string {
  if (area.level === "barangay") return "Barangay";
  if (area.level === "city")
    return /city/i.test(area.labels.primary) ? "City" : "Municipality";
  return "Province";
}

/** Parent place(s) that tell same-named areas apart, e.g. "La Trinidad, Benguet". */
export function areaContextLabel(area: AreaLike): string {
  if (area.level === "province") return "";
  const parts =
    area.level === "city"
      ? [area.labels.secondary]
      : [area.labels.secondary, area.labels.tertiary];
  return parts.filter((part): part is string => Boolean(part)).join(", ");
}
