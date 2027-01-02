import { pcodeAtLevel } from "#/lib/psgc.ts";
import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import type { AreaResolutionOutcome, Pcode } from "#/resolver/area-types.ts";

/**
 * How an outage was placed on the map: by the code matcher alone, with the
 * AI's help for names the rules could not read, or as every barangay on its
 * feeder because neither could.
 */
export type PlacedBy = "rules" | "ai" | "feeder";

export interface AreaOverlayOutage extends AreaResolutionOutcome {
  ongoing: boolean;
  resolvedRecently: boolean;
  scheduled?: boolean;
  /** Updates stopped before its end was known, so it is not shaded. */
  unconfirmed?: boolean;
  placedBy: PlacedBy;
  /** Barangay and municipality pcodes the AI added or widened (FR-056). */
  aiPcodes?: Pcode[];
}

export interface PcodeTally {
  ongoing: number;
  resolvedRecently: number;
  scheduled: number;
}

export interface CountMap extends Map<Pcode, PcodeTally> {}

export interface AreaOverlayCounts {
  province: CountMap;
  city: CountMap;
  barangay: CountMap;
}

function bump(map: CountMap, pcode: Pcode, key: keyof PcodeTally, by = 1) {
  const entry = map.get(pcode) ?? {
    ongoing: 0,
    resolvedRecently: 0,
    scheduled: 0,
  };
  entry[key] += by;
  map.set(pcode, entry);
}

/**
 * Fills the map tallies from the resolved outages. When `barangaysByCity` is
 * supplied, a municipality-wide advisory also fills that municipality's
 * barangays at the barangay level.
 */
export function aggregateOverlay(
  outages: readonly AreaOverlayOutage[],
  barangaysByCity?: BarangaysByCity,
): {
  counts: AreaOverlayCounts;
  partial: AreaOverlayPartial;
} {
  const province: CountMap = new Map();
  const city: CountMap = new Map();
  const barangay: CountMap = new Map();
  const wholeProvince = new Set<Pcode>();
  const wholeCity = new Set<Pcode>();
  const wholeBarangay = new Set<Pcode>();

  for (const outage of outages) {
    const tallyKey: keyof PcodeTally | null = outage.ongoing
      ? "ongoing"
      : outage.resolvedRecently
        ? "resolvedRecently"
        : outage.scheduled
          ? "scheduled"
          : null;
    if (tallyKey === null) continue;

    for (const mun of outage.municipalities) {
      if (mun.scope.kind === "included") {
        for (const b of mun.scope.barangays) {
          const bp = pcodeAtLevel(b.pcode, "barangay");
          const cp = pcodeAtLevel(b.pcode, "city");
          const pp = pcodeAtLevel(b.pcode, "province");
          if (bp) {
            bump(barangay, bp, tallyKey);
            if (b.scope.kind === "whole") wholeBarangay.add(bp);
          }
          if (cp) bump(city, cp, tallyKey);
          if (pp) bump(province, pp, tallyKey);
        }
      } else {
        const cp = pcodeAtLevel(mun.pcode, "city");
        const pp = pcodeAtLevel(mun.pcode, "province");
        if (cp) {
          bump(city, cp, tallyKey);
          if (mun.scope.kind === "whole") wholeCity.add(cp);
        }
        if (pp) {
          bump(province, pp, tallyKey);
          if (mun.scope.kind === "whole") wholeProvince.add(pp);
        }
        if (
          cp &&
          barangaysByCity &&
          (mun.scope.kind === "whole" || mun.scope.kind === "excluded")
        ) {
          const cityBarangays = barangaysByCity[cp] ?? [];
          if (mun.scope.kind === "whole") {
            for (const b of cityBarangays) {
              bump(barangay, b.pcode, tallyKey);
              wholeBarangay.add(b.pcode);
            }
          } else if (mun.scope.kind === "excluded") {
            const excluded = new Set<string>();
            for (const b of mun.scope.barangays) {
              const bp = pcodeAtLevel(b.pcode, "barangay");
              if (bp) excluded.add(bp);
            }
            for (const b of cityBarangays) {
              if (excluded.has(b.pcode)) continue;
              bump(barangay, b.pcode, tallyKey);
              wholeBarangay.add(b.pcode);
            }
          }
        }
      }
    }
  }

  return {
    counts: { province, city, barangay },
    partial: {
      province: minusWhole(province, wholeProvince),
      city: minusWhole(city, wholeCity),
      barangay: minusWhole(barangay, wholeBarangay),
    },
  };
}

function minusWhole(counts: CountMap, whole: Set<Pcode>): Set<Pcode> {
  const out = new Set<Pcode>();
  for (const pcode of counts.keys()) {
    if (!whole.has(pcode)) out.add(pcode);
  }
  return out;
}

export function tallyColor(tally: PcodeTally): string | null {
  if (tally.ongoing > 0) {
    return RED_SHADES[Math.min(tally.ongoing, RED_SHADES.length) - 1];
  }
  if (tally.scheduled > 0) {
    return BLUE_SHADES[Math.min(tally.scheduled, BLUE_SHADES.length) - 1];
  }
  if (tally.resolvedRecently > 0) return GREEN;
  return null;
}

export function tallyStrokeColor(tally: PcodeTally): string | null {
  if (tally.ongoing > 0) return "#991b1b";
  if (tally.scheduled > 0) return "#1d4ed8";
  if (tally.resolvedRecently > 0) return "#15803d";
  return null;
}

const GREEN = "#22c55e";

const BLUE_SHADES = ["#60a5fa", "#3b82f6", "#2563eb", "#0b4fd9"];

const RED_SHADES = ["#f87171", "#ef4444", "#dc2626", "#b91c1c"];

export interface AreaOverlayPartial {
  province: Set<Pcode>;
  city: Set<Pcode>;
  barangay: Set<Pcode>;
}
