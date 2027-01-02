import type {
  AreaOverlayOutage,
  PlacedBy,
} from "../components/area-overlay.ts";
import { normalizeLegacyPcode, pcodeAtLevel } from "../lib/psgc.ts";
import type {
  AreaResolution,
  BarangayAffect,
  BarangayScope,
  MunicipalityAffect,
  Pcode,
} from "../resolver/area-types.ts";
import { mergeResolutions } from "../resolver/merge.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import type { FeederBarangayPair } from "./adms/types.ts";
import type { Advisory } from "./advisory/types.ts";
import { MATCHING_RULES_VERSION } from "./areas/matcher.ts";
import {
  type AreaReference,
  matchAdvisory,
  type Reach,
  reachOfResolution,
  type ServedBarangay,
} from "./areas/reach.ts";
import { normalizePlace } from "./areas/text.ts";
import type { Crosswalk, CrosswalkEntry } from "./crosswalk/crosswalk.ts";
import { placementKey } from "./store/codec.ts";
import type { OutageStore, SavedPlacement } from "./store/types.ts";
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

type PlacementFlags = {
  ongoing: boolean;
  resolvedRecently: boolean;
  scheduled?: boolean;
};

interface LivePlacement {
  outage: AreaOverlayOutage;
  rulesComplete: boolean;
}

export function isFreshPlacement(
  saved: SavedPlacement | undefined,
  advisory: Advisory,
): saved is SavedPlacement {
  return (
    saved !== undefined &&
    saved.areaKey === resolutionKey(advisory.area, advisory.feeder) &&
    saved.rulesVersion === MATCHING_RULES_VERSION
  );
}

/** Places each advisory on the map: saved placement first, then code matcher, saved AI answers, then every barangay on its feeder. */
export async function placeAdvisories(
  store: OutageStore,
  reference: AreaReference,
  pairs: readonly FeederBarangayPair[],
  items: readonly { advisory: Advisory; flags: PlacementFlags }[],
  /** Saved placements already read for these items (`listPlacements`); a missing key means none is saved. */
  preloaded?: Map<string, SavedPlacement>,
): Promise<AreaOverlayOutage[]> {
  const placements =
    preloaded ??
    (await store.loadPlacements(
      items.map(({ advisory }) => ({
        utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
        kind: advisory.kind,
        id: advisory.id,
      })),
    ));
  const fresh = items.map(({ advisory }) => {
    const key = placementKey(
      advisory.utilityId ?? DEFAULT_UTILITY_ID,
      advisory.kind,
      advisory.id,
    );
    const saved = placements.get(key);
    return isFreshPlacement(saved, advisory) ? saved : undefined;
  });
  const metadata = fresh.some(Boolean) ? areaMetadata(reference) : undefined;
  const results: (AreaOverlayOutage | undefined)[] = items.map(
    ({ advisory, flags }, index) => {
      const saved = fresh[index];
      return saved && metadata
        ? fromPlacement(saved, advisory, flags, metadata)
        : undefined;
    },
  );
  const pending = items.flatMap(({ advisory, flags }, index) =>
    fresh[index] ? [] : [{ index, advisory, flags }],
  );
  if (pending.length > 0) {
    const placed = await placeLive(
      store,
      reference,
      pairs,
      pending.map(({ advisory, flags }) => ({ advisory, flags })),
    );
    pending.forEach(({ index }, i) => {
      results[index] = placed[i].outage;
    });
  }
  return results as AreaOverlayOutage[];
}

async function placeLive(
  store: OutageStore,
  reference: AreaReference,
  pairs: readonly FeederBarangayPair[],
  items: readonly { advisory: Advisory; flags: PlacementFlags }[],
): Promise<LivePlacement[]> {
  if (items.length === 0) return [];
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
  const savedResolutions =
    aiKeys.length > 0 ? await store.loadResolutions(aiKeys) : undefined;

  return active.map(({ advisory, flags, match, aiKey }) => {
    const rulesComplete = match?.complete === true;
    if (match?.complete) {
      return {
        outage: fromResolution(advisory, match.resolution, flags, "rules"),
        rulesComplete,
      };
    }
    const ai = aiKey ? savedResolutions?.get(aiKey) : undefined;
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
          outage: {
            ...fromResolution(advisory, merged, flags, "ai"),
            aiPcodes: aiAdded(rules, merged),
          },
          rulesComplete,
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
      return {
        outage: fromResolution(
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
        ),
        rulesComplete,
      };
    }
    return {
      outage: toOutcome(
        advisory,
        feederPairs,
        reference.crosswalk,
        flags,
        fallbackUnresolved,
      ),
      rulesComplete,
    };
  });
}

export async function computePlacements(
  store: OutageStore,
  reference: AreaReference,
  pairs: readonly FeederBarangayPair[],
  advisories: readonly Advisory[],
  now = new Date(),
): Promise<SavedPlacement[]> {
  const flags: PlacementFlags = { ongoing: false, resolvedRecently: false };
  const live = await placeLive(
    store,
    reference,
    pairs,
    advisories.map((advisory) => ({ advisory, flags })),
  );
  const gazetteerVersion = reference.matcher.version();
  return advisories.map((advisory, index) => {
    const { outage, rulesComplete } = live[index];
    return {
      utilityId: advisory.utilityId ?? DEFAULT_UTILITY_ID,
      kind: advisory.kind,
      id: advisory.id,
      areaKey: resolutionKey(advisory.area, advisory.feeder),
      gazetteerVersion,
      rulesVersion: MATCHING_RULES_VERSION,
      placedBy: outage.placedBy,
      affected: affectedOf(outage),
      resolution: {
        municipalities: outage.municipalities,
        unresolved: [...outage.unresolved],
      },
      rulesComplete,
      ...(outage.aiPcodes ? { aiPcodes: [...outage.aiPcodes] } : {}),
      unresolved: [...outage.unresolved],
      updatedAt: now,
    };
  });
}

export function placementReach(
  reference: AreaReference,
  placement: SavedPlacement,
  advisory: Advisory,
  barangay: ServedBarangay,
): Reach {
  if (
    reference.mappedFeeders.size > 0 &&
    (!advisory.feeder || !barangay.feeders.includes(advisory.feeder))
  ) {
    return { kind: "elsewhere" };
  }
  if (placement.rulesComplete === false) return { kind: "unclear" };
  if (placement.resolution) {
    return reachOfResolution(placement.resolution, barangay);
  }
  const pcode = barangay.pcode;
  if (pcode) {
    const own = placement.affected[pcode];
    if (own) return { kind: "named", scope: own };
    const cityPcode = pcodeAtLevel(pcode, "city");
    const cityScope = cityPcode ? placement.affected[cityPcode] : undefined;
    if (cityScope) {
      if (cityScope.kind === "whole") {
        return { kind: "named", scope: { kind: "whole" } };
      }
      if (cityScope.kind === "partial") return { kind: "unclear" };
      if (cityScope.kind === "excluded") {
        return cityScope.areas.includes(pcode)
          ? { kind: "elsewhere" }
          : { kind: "named", scope: { kind: "whole" } };
      }
      if (cityScope.kind === "included" && cityScope.areas.includes(pcode)) {
        return { kind: "named", scope: { kind: "whole" } };
      }
    }
  }
  return placement.placedBy === "feeder"
    ? { kind: "unclear" }
    : { kind: "elsewhere" };
}

function affectedOf(outage: AreaOverlayOutage): Record<string, BarangayScope> {
  const affected: Record<string, BarangayScope> = {};
  for (const municipality of outage.municipalities) {
    if (municipality.scope.kind === "included") {
      for (const barangay of municipality.scope.barangays) {
        if (barangay.pcode) affected[barangay.pcode] = barangay.scope;
      }
      continue;
    }
    if (!municipality.pcode) continue;
    if (municipality.scope.kind === "excluded") {
      const codes = municipality.scope.barangays.flatMap((b) =>
        b.pcode ? [b.pcode] : [],
      );
      if (codes.length > 0) {
        affected[municipality.pcode] = {
          kind: "excluded",
          areas: codes as [string, ...string[]],
        };
      }
      continue;
    }
    affected[municipality.pcode] = { kind: municipality.scope.kind };
  }
  return affected;
}

interface AreaMetadata {
  barangays: Map<
    string,
    { id: number; name: string; cityPcode: string; city: string }
  >;
  cities: Map<string, string>;
}

function areaMetadata(reference: AreaReference): AreaMetadata {
  const barangays: AreaMetadata["barangays"] = new Map();
  const cities: AreaMetadata["cities"] = new Map();
  for (const [id, entry] of reference.crosswalk.entries) {
    cities.set(entry.cityPcode, entry.city);
    if (!entry.pcode) continue;
    barangays.set(entry.pcode, {
      id,
      name: entry.barangay,
      cityPcode: entry.cityPcode,
      city: entry.city,
    });
  }
  for (const barangay of reference.barangays) {
    if (!barangay.pcode) continue;
    const cityPcode = pcodeAtLevel(barangay.pcode, "city") ?? barangay.pcode;
    cities.set(cityPcode, barangay.municipality);
    if (!barangays.has(barangay.pcode)) {
      barangays.set(barangay.pcode, {
        id: barangay.id,
        name: barangay.name,
        cityPcode,
        city: barangay.municipality,
      });
    }
  }
  return { barangays, cities };
}

function fromPlacement(
  placement: SavedPlacement,
  advisory: Advisory,
  flags: PlacementFlags,
  metadata: AreaMetadata,
): AreaOverlayOutage {
  if (placement.resolution) {
    const outage = fromResolution(
      advisory,
      placement.resolution,
      flags,
      placement.placedBy,
    );
    return placement.aiPcodes
      ? { ...outage, aiPcodes: [...placement.aiPcodes] }
      : outage;
  }
  const groups = new Map<
    string,
    {
      name: string;
      scope?: MunicipalityAffect["scope"];
      barangays: BarangayAffect[];
    }
  >();
  const groupFor = (cityPcode: string, fallbackName: string) => {
    let group = groups.get(cityPcode);
    if (!group) {
      group = {
        name: metadata.cities.get(cityPcode) ?? fallbackName,
        barangays: [],
      };
      groups.set(cityPcode, group);
    }
    return group;
  };
  const confidence =
    placement.placedBy === "feeder" ? ("medium" as const) : ("high" as const);
  for (const [code, scope] of Object.entries(placement.affected)) {
    const meta = metadata.barangays.get(code);
    const isBarangay =
      meta !== undefined || pcodeAtLevel(code, "barangay") !== undefined;
    if (isBarangay) {
      const cityPcode = meta?.cityPcode ?? pcodeAtLevel(code, "city") ?? code;
      const group = groupFor(cityPcode, meta?.city ?? code);
      group.barangays.push({
        id: meta?.id ?? numericId(code),
        name: meta?.name ?? code,
        pcode: code,
        confidence,
        scope,
      });
      continue;
    }
    const group = groupFor(code, code);
    if (scope.kind === "whole" || scope.kind === "partial") {
      group.scope = { kind: scope.kind };
      continue;
    }
    if (scope.kind === "excluded") {
      const excluded = scope.areas.map((pcode) => {
        const b = metadata.barangays.get(pcode);
        return {
          id: b?.id ?? numericId(pcode),
          name: b?.name ?? pcode,
          pcode,
          confidence: "high" as const,
          scope: { kind: "whole" as const },
        };
      });
      group.scope =
        excluded.length > 0
          ? {
              kind: "excluded",
              barangays: excluded as [BarangayAffect, ...BarangayAffect[]],
            }
          : { kind: "whole" };
      continue;
    }
    if (scope.kind === "included") {
      for (const pcode of scope.areas) {
        const b = metadata.barangays.get(pcode);
        group.barangays.push({
          id: b?.id ?? numericId(pcode),
          name: b?.name ?? pcode,
          pcode,
          confidence,
          scope: { kind: "whole" },
        });
      }
    }
  }
  const municipalities: MunicipalityAffect[] = [...groups].map(
    ([pcode, group]) => ({
      id: numericId(pcode),
      name: group.name,
      pcode,
      confidence,
      scope: group.scope ?? {
        kind: "included" as const,
        barangays: group.barangays as [BarangayAffect, ...BarangayAffect[]],
      },
    }),
  );
  return {
    key: overlayKey(advisory),
    kind: advisory.kind,
    outageId: advisory.id,
    municipalities,
    unresolved: [...placement.unresolved],
    placedBy: placement.placedBy,
    ...(placement.aiPcodes ? { aiPcodes: [...placement.aiPcodes] } : {}),
    ...flags,
  };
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
  placedBy: PlacedBy,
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
