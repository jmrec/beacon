import { repairMojibake } from "#/lib/mojibake.ts";
import { tileIdToPsgc } from "#/lib/psgc.ts";
import { cityNameFor, provinceNameFor } from "./benguet-map.ts";
import { canBeHomeArea, type HomeArea } from "./home-area.ts";
import {
  resolveNationalUtilityIds,
  utilitiesByMunicipalityTileId,
} from "./national-map.ts";
import type { AreaLabels } from "./sheet.ts";

export interface PolygonFeatureLike {
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: Record<string, unknown> | null;
}

function pointInRing(
  lng: number,
  lat: number,
  ring: readonly unknown[],
): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    const xi = a[0];
    const yi = a[1];
    const xj = b[0];
    const yj = b[1];
    if (
      typeof xi !== "number" ||
      typeof yi !== "number" ||
      typeof xj !== "number" ||
      typeof yj !== "number"
    ) {
      continue;
    }
    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi || Number.EPSILON) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(
  lng: number,
  lat: number,
  rings: readonly unknown[],
): boolean {
  if (rings.length === 0 || !Array.isArray(rings[0])) return false;
  if (!pointInRing(lng, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    const hole = rings[i];
    if (Array.isArray(hole) && pointInRing(lng, lat, hole)) return false;
  }
  return true;
}

export function pointInGeometry(
  coords: { longitude: number; latitude: number },
  geometry: PolygonFeatureLike["geometry"],
): boolean {
  if (!geometry?.coordinates || !Array.isArray(geometry.coordinates)) {
    return false;
  }
  const { longitude: lng, latitude: lat } = coords;
  if (geometry.type === "Polygon") {
    return pointInPolygonRings(lng, lat, geometry.coordinates);
  }
  if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly) && pointInPolygonRings(lng, lat, poly)) {
        return true;
      }
    }
  }
  return false;
}

export function findFeatureAtPoint<T extends PolygonFeatureLike>(
  coords: { longitude: number; latitude: number },
  features: readonly T[],
  excludeSubMun = false,
): T | null {
  for (const feature of features) {
    if (excludeSubMun && feature.properties?.geo_level === "SubMun") continue;
    if (pointInGeometry(coords, feature.geometry)) return feature;
  }
  return null;
}

export interface LocatedAreaResolution {
  homeArea: HomeArea;
  utilityId: string | undefined;
}

function textProp(
  props: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  const val = props?.[key];
  if (val == null) return undefined;
  const text = repairMojibake(String(val)).trim();
  return text.length > 0 ? text : undefined;
}

export function resolveLocatedArea({
  coords,
  barangayFeatures,
  cityFeatures,
  currentUtilityId,
  cityNames,
  provinceNames,
}: {
  coords: { longitude: number; latitude: number };
  barangayFeatures: readonly PolygonFeatureLike[];
  cityFeatures: readonly PolygonFeatureLike[];
  currentUtilityId: string;
  cityNames?: Record<string, string>;
  provinceNames?: Record<string, string>;
}): LocatedAreaResolution | null {
  const barangay = findFeatureAtPoint(coords, barangayFeatures, true);
  const city = findFeatureAtPoint(coords, cityFeatures, false);
  const bProps = barangay?.properties ?? null;
  const cProps = city?.properties ?? null;

  const barangayPcode =
    bProps?.adm4_psgc != null ? tileIdToPsgc(bProps.adm4_psgc) : undefined;
  const cityPcode =
    cProps?.adm3_psgc != null
      ? tileIdToPsgc(cProps.adm3_psgc)
      : bProps?.adm3_psgc != null
        ? tileIdToPsgc(bProps.adm3_psgc)
        : undefined;

  const utilityProps = cProps ?? bProps;
  const candidateUtilities = utilityProps
    ? resolveNationalUtilityIds(utilityProps, "city", undefined)
    : [];
  const fallbackUtilities =
    candidateUtilities.length > 0 || !cityPcode
      ? candidateUtilities
      : (utilitiesByMunicipalityTileId().get(Number(cityPcode)) ?? []);
  const utilityId = fallbackUtilities.includes(currentUtilityId)
    ? currentUtilityId
    : fallbackUtilities[0];

  const cityLabel =
    textProp(cProps, "adm3_en") ??
    textProp(bProps, "adm3_en") ??
    cityNameFor(cityPcode, cityNames);
  const provinceLabel =
    textProp(cProps, "adm2_en") ??
    textProp(bProps, "adm2_en") ??
    provinceNameFor(cityPcode ?? barangayPcode, provinceNames);

  if (barangayPcode && canBeHomeArea(barangayPcode)) {
    const primary = textProp(bProps, "adm4_en");
    if (primary) {
      const secondary = [cityLabel, provinceLabel].filter(Boolean).join(", ");
      const labels: AreaLabels = {
        primary,
        ...(secondary ? { secondary } : {}),
      };
      return {
        homeArea: {
          pcode: barangayPcode,
          labels,
          ...(utilityId ? { utilityId } : {}),
        },
        utilityId,
      };
    }
  }

  if (cityPcode && canBeHomeArea(cityPcode) && cityLabel) {
    const labels: AreaLabels = {
      primary: cityLabel,
      ...(provinceLabel ? { secondary: provinceLabel } : {}),
    };
    return {
      homeArea: {
        pcode: cityPcode,
        labels,
        ...(utilityId ? { utilityId } : {}),
      },
      utilityId,
    };
  }

  return null;
}
