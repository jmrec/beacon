import type {
  AreaOverlayOutage,
  PlacedBy,
} from "../components/area-overlay.ts";
import { normalizeLegacyPcode } from "../lib/psgc.ts";
import type {
  AreaResolution,
  BarangayAffect,
  MunicipalityAffect,
  Pcode,
} from "../resolver/area-types.ts";
import { mergeResolutions } from "../resolver/merge.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { type AreaReference, matchAdvisory } from "./areas/reach.ts";
import { normalizePlace } from "./areas/text.ts";
import type { Crosswalk, CrosswalkEntry } from "./crosswalk/crosswalk.ts";
import type { OutageStore } from "./store/types.ts";
import { DEFAULT_UTILITY_ID } from "./utilities.ts";

const numericId = (pcode: string) => Number(pcode.replace(/\D/g, ""));

export const advisoryScopeKey = (
  advisory: Pick<Advisory, "utilityId" | "kind" | "id">,
) =>
  `${advisory.utilityId ?? DEFAULT_UTILITY_ID}:${advisory.kind}:${advisory.id}`;

function overlayKey(advisory: Pick<Advisory, "utilityId" | "kind" | "id">) {
  const utilityId = advisory.utilityId ?? DEFAULT_UTILITY_ID;
  return utilityId === DEFAULT_UTILITY_ID
    ? `${advisory.kind}:${advisory.id}`
    : advisoryScopeKey(advisory);
}

function normalizeResolutionPcodes(resolution: AreaResolution): AreaResolution {
  return {
    ...resolution,
    municipalities: resolution.municipalities.map((municipality) => {
      const scope = municipality.scope;
      return {
        ...municipality,
        pcode: normalizeLegacyPcode(municipality.pcode),
        scope:
          scope.kind === "included" || scope.kind === "excluded"
            ? {
                ...scope,
                barangays: scope.barangays.map((barangay) => ({
                  ...barangay,
                  pcode: normalizeLegacyPcode(barangay.pcode),
                })) as [BarangayAffect, ...BarangayAffect[]],
              }
            : scope,
      };
    }),
  };
}

export function gateAiResolution(resolution: AreaResolution): {
  accepted: AreaResolution;
  held: string[];
} {
  const normalized = normalizeResolutionPcodes(resolution);
  const held: string[] = [];
  const municipalities: MunicipalityAffect[] = [];
  for (const municipality of normalized.municipalities) {
    if (municipality.confidence === "low") {
      const barangays =
        municipality.scope.kind === "included" ||
        municipality.scope.kind === "excluded"
          ? municipality.scope.barangays
          : [];
      if (barangays.length === 0) held.push(municipality.name);
      else for (const b of barangays) held.push(b.mention ?? b.name);
      continue;
    }
    if (
      municipality.scope.kind !== "included" &&
      municipality.scope.kind !== "excluded"
    ) {
      municipalities.push(municipality);
      continue;
    }
    const barangays = municipality.scope.barangays.filter((b) => {
      if (b.confidence === "low") {
        held.push(b.mention ?? b.name);
        return false;
      }
      return true;
    });
    if (barangays.length === 0) continue;
    municipalities.push({
      ...municipality,
      scope: {
        kind: municipality.scope.kind,
        barangays: barangays as [BarangayAffect, ...BarangayAffect[]],
      },
    });
  }
  return {
    accepted: { municipalities, unresolved: [...normalized.unresolved] },
    held,
  };
}

/** Places each advisory on the map: code matcher first, then saved AI answers, then every barangay on its feeder. */
export async function placeAdvisories(
  store: OutageStore,
  reference: AreaReference,
  pairs: readonly FeederBarangayPair[],
  items: readonly {
    advisory: Advisory;
    flags: { ongoing: boolean; resolvedRecently: boolean; scheduled?: boolean };
  }[],
): Promise<AreaOverlayOutage[]> {
  const pairsByFeeder = groupByFeeder(pairs);
  const active = items.map(({ advisory, flags }) => {
    const match = matchAdvisory(reference, advisory);
    const aiKey =
      match?.complete || !advisory.area.trim()
        ? null
        : resolutionKey(advisory.area, advisory.feeder);
    return { advisory, flags, match, aiKey };
  });

  const aiKeys = active.flatMap(({ aiKey }) => (aiKey ? [aiKey] : []));
  const saved = await store.loadResolutions(aiKeys);

  return active.map(({ advisory, flags, match, aiKey }) => {
    if (match?.complete) {
      return fromResolution(advisory, match.resolution, flags, "rules");
    }
    const ai = aiKey ? saved.get(aiKey) : undefined;
    let fallbackUnresolved: string[] = [];
    if (ai) {
      const rules = match?.resolution ?? {
        municipalities: [],
        unresolved: [],
      };
      // Names the AI could not place that the matcher now reads (e.g. after an
      // alias was added) are no longer unresolved. Keep any that overlap a
      // name still unread, so a reworded name is not dropped by mistake.
      const unread = match?.unexplained.map(normalizePlace);
      const { accepted, held } = gateAiResolution(ai.resolution);
      const merged = mergeResolutions(rules, {
        ...accepted,
        unresolved: [
          ...(unread
            ? accepted.unresolved.filter((name) => {
                const n = normalizePlace(name);
                return unread.some((u) => u.includes(n) || n.includes(u));
              })
            : accepted.unresolved),
          ...held,
        ],
      });
      if (merged.municipalities.length > 0) {
        return {
          ...fromResolution(advisory, merged, flags, "ai"),
          aiPcodes: aiAdded(rules, merged),
        };
      }
      fallbackUnresolved = [...new Set([...merged.unresolved, ...held])];
    }
    const feederPairs = pairsByFeeder.get(advisory.feeder ?? "") ?? [];
    if (
      reference.mappedFeeders.size === 0 &&
      match &&
      match.resolution.municipalities.length > 0
    ) {
      return fromResolution(
        advisory,
        {
          municipalities: match.resolution.municipalities,
          unresolved: [
            ...new Set([
              ...match.resolution.unresolved,
              ...match.unexplained,
              ...fallbackUnresolved,
            ]),
          ],
        },
        flags,
        "rules",
      );
    }
    return toOutcome(
      advisory,
      feederPairs,
      reference.crosswalk,
      flags,
      fallbackUnresolved,
    );
  });
}

/** Pcodes in `merged` the rules did not read: new barangays, new or widened municipalities. */
function aiAdded(rules: AreaResolution, merged: AreaResolution): Pcode[] {
  const before = new Map(rules.municipalities.map((m) => [m.pcode, m]));
  const known = new Set(rules.municipalities.flatMap((m) => includedPcodes(m)));
  const added: Pcode[] = [];
  for (const m of merged.municipalities) {
    const old = m.pcode ? before.get(m.pcode) : undefined;
    if (m.pcode && (!old || old.scope.kind !== m.scope.kind)) {
      added.push(m.pcode);
    }
    for (const p of includedPcodes(m)) if (!known.has(p)) added.push(p);
  }
  return added;
}

function includedPcodes(m: MunicipalityAffect): Pcode[] {
  return m.scope.kind === "included"
    ? m.scope.barangays.flatMap((b) => (b.pcode ? [b.pcode] : []))
    : [];
}

function groupByFeeder(
  pairs: readonly FeederBarangayPair[],
): Map<string, FeederBarangayPair[]> {
  const map = new Map<string, FeederBarangayPair[]>();
  for (const pair of pairs) {
    map.set(pair.feeder, [...(map.get(pair.feeder) ?? []), pair]);
  }
  return map;
}

function fromResolution(
  advisory: Advisory,
  resolution: AreaResolution,
  flags: { ongoing: boolean; resolvedRecently: boolean; scheduled?: boolean },
  placedBy: Exclude<PlacedBy, "feeder">,
): AreaOverlayOutage {
  const unresolved = [...resolution.unresolved];
  const municipalities: MunicipalityAffect[] = [];
  for (const municipality of resolution.municipalities) {
    if (municipality.scope.kind !== "included") {
      municipalities.push(municipality);
      continue;
    }
    const placed: BarangayAffect[] = [];
    for (const barangay of municipality.scope.barangays) {
      if (barangay.pcode) placed.push(barangay);
      else unresolved.push(`${barangay.name} (${municipality.name})`);
    }
    if (placed.length > 0) {
      municipalities.push({
        ...municipality,
        scope: {
          kind: "included",
          barangays: placed as [BarangayAffect, ...BarangayAffect[]],
        },
      });
    }
  }
  return {
    key: overlayKey(advisory),
    kind: advisory.kind,
    outageId: advisory.id,
    municipalities,
    unresolved,
    placedBy,
    ...flags,
  };
}

function toOutcome(
  advisory: Advisory,
  pairs: readonly FeederBarangayPair[],
  crosswalk: Crosswalk,
  flags: { ongoing: boolean; resolvedRecently: boolean; scheduled?: boolean },
  extraUnresolved: readonly string[] = [],
): AreaOverlayOutage {
  const byCity = new Map<
    string,
    { entry: CrosswalkEntry; barangays: BarangayAffect[] }
  >();
  const unresolved: string[] = [];
  const seen = new Set<number>();

  for (const pair of pairs) {
    if (seen.has(pair.barangayId)) continue;
    seen.add(pair.barangayId);
    const entry = crosswalk.entries.get(pair.barangayId);
    if (!entry) {
      unresolved.push(`${pair.barangay} (${pair.municipality})`);
      continue;
    }
    const group = byCity.get(entry.cityPcode) ?? { entry, barangays: [] };
    group.barangays.push({
      id: pair.barangayId,
      name: entry.barangay,
      pcode: entry.pcode,
      confidence: "medium",
      scope: { kind: "partial" },
    });
    byCity.set(entry.cityPcode, group);
  }
  if (pairs.length === 0) unresolved.push(advisory.area || advisory.feederRaw);
  for (const name of extraUnresolved) {
    if (!unresolved.includes(name)) unresolved.push(name);
  }

  const municipalities: MunicipalityAffect[] = [...byCity.values()].map(
    ({ entry, barangays }) => ({
      id: numericId(entry.cityPcode),
      name: entry.city,
      pcode: entry.cityPcode,
      confidence: "medium",
      scope: {
        kind: "included",
        barangays: barangays as [BarangayAffect, ...BarangayAffect[]],
      },
    }),
  );

  return {
    key: overlayKey(advisory),
    kind: advisory.kind,
    outageId: advisory.id,
    municipalities,
    unresolved,
    placedBy: "feeder",
    ...flags,
  };
}
