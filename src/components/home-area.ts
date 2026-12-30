import { useMemo, useSyncExternalStore } from "react";
import {
  areaLevelOfPsgc,
  normalizeLegacyPcode,
  pcodeAtLevel,
} from "#/lib/psgc.ts";
import { getUtility, listActiveUtilities } from "#/outages/utilities.ts";
import type { AreaLabels } from "./sheet.ts";

export interface HomeArea {
  pcode: string;
  labels: AreaLabels;
  utilityId?: string;
}

interface UtilityMaps {
  city: Map<string, string[]>;
  province: Map<string, string[]>;
}

let utilityMaps: UtilityMaps | null = null;

function addUtility(map: Map<string, string[]>, pcode: string, id: string) {
  const ids = map.get(pcode);
  if (!ids) {
    map.set(pcode, [id]);
  } else if (!ids.includes(id)) {
    ids.push(id);
  }
}

function buildUtilityMaps(): UtilityMaps {
  if (utilityMaps) return utilityMaps;
  const city = new Map<string, string[]>();
  const province = new Map<string, string[]>();
  for (const utility of listActiveUtilities()) {
    for (const municipality of utility.municipalities) {
      const cityPcode = pcodeAtLevel(municipality, "city");
      if (cityPcode) addUtility(city, cityPcode, utility.id);
      const provincePcode = pcodeAtLevel(municipality, "province");
      if (provincePcode && areaLevelOfPsgc(provincePcode) === "province") {
        addUtility(province, provincePcode, utility.id);
      }
    }
  }
  utilityMaps = { city, province };
  return utilityMaps;
}

function activeFallback(fallbackUtilityId?: string): string[] {
  return fallbackUtilityId && getUtility(fallbackUtilityId)?.active
    ? [fallbackUtilityId]
    : [];
}

/** Active utilities whose franchise covers this PSGC, in catalog order. */
export function servingUtilityIds(
  pcode: string,
  fallbackUtilityId?: string,
): string[] {
  const level = areaLevelOfPsgc(pcode);
  if (!level) return activeFallback(fallbackUtilityId);
  const maps = buildUtilityMaps();
  let ids: string[] | undefined;
  if (level === "province") {
    ids = maps.province.get(pcode);
  } else {
    const city = pcodeAtLevel(pcode, "city");
    ids = city ? maps.city.get(city) : undefined;
  }
  return ids && ids.length > 0 ? [...ids] : activeFallback(fallbackUtilityId);
}

/** A saved area's utilityId is a legacy fallback when no utility serves it. */
export function areaUtilityIds(area: HomeArea): string[] {
  return servingUtilityIds(area.pcode, area.utilityId);
}

export function isAreaForUtility(area: HomeArea, utilityId: string): boolean {
  return areaUtilityIds(area).includes(utilityId);
}

export function preferredUtilityForArea(
  area: HomeArea,
  selectedUtilityId?: string,
): string | undefined {
  const ids = areaUtilityIds(area);
  if (selectedUtilityId && ids.includes(selectedUtilityId)) {
    return selectedUtilityId;
  }
  return ids[0] ?? selectedUtilityId;
}

function storedArea(area: HomeArea): HomeArea {
  return {
    pcode: area.pcode,
    labels: area.labels,
    ...(area.utilityId ? { utilityId: area.utilityId } : {}),
  };
}

function parseStoredUtilityId(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

const KEY = "beacon:home-area";
const PINS_KEY = "beacon:pinned-areas";
export const MAX_PINNED_AREAS = 20;
const SKIPPED_KEY = "beacon:home-area-skipped";
const CHANGE = "beacon:home-area-change";

export function canBeHomeArea(pcode: string): boolean {
  return areaLevelOfPsgc(pcode) !== null;
}

export function readHomeArea(): HomeArea | null {
  try {
    return parseHomeArea(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

/** Storage can throw (quota, private mode); report failure instead. */
export function saveHomeArea(area: HomeArea | null): boolean {
  try {
    if (area) {
      window.localStorage.setItem(KEY, JSON.stringify(storedArea(area)));
    } else {
      window.localStorage.removeItem(KEY);
    }
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CHANGE));
  return true;
}

export function shouldAskForHomeArea(): boolean {
  try {
    return !readHomeArea() && !window.localStorage.getItem(SKIPPED_KEY);
  } catch {
    return false;
  }
}

export function skipHomeArea() {
  window.localStorage.setItem(SKIPPED_KEY, "1");
}

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGE, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const snapshot = () => window.localStorage.getItem(KEY);

function parseHomeArea(raw: string | null): HomeArea | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<HomeArea>;
    const pcode =
      typeof parsed.pcode === "string"
        ? normalizeLegacyPcode(parsed.pcode)
        : undefined;
    if (!pcode || !canBeHomeArea(pcode)) return null;
    if (typeof parsed.labels?.primary !== "string") return null;
    const utilityId = parseStoredUtilityId(parsed.utilityId);
    return {
      pcode,
      labels: parsed.labels,
      ...(utilityId ? { utilityId } : {}),
    };
  } catch {
    return null;
  }
}

export function useHomeArea(): HomeArea | null {
  const raw = useSyncExternalStore(subscribe, snapshot, () => null);
  return useMemo(() => parseHomeArea(raw), [raw]);
}

export function useHomeAreaPcode(): string | null {
  return useHomeArea()?.pcode ?? null;
}

/** The area the app is about right now. */
export function useCurrentArea(): HomeArea | null {
  return useHomeArea();
}

/** Drops invalid entries and duplicates, and keeps at most MAX_PINNED_AREAS. */
export function parsePinnedAreas(raw: string | null): HomeArea[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: HomeArea[] = [];
    for (const item of list as Partial<HomeArea>[]) {
      const pcode =
        typeof item?.pcode === "string"
          ? normalizeLegacyPcode(item.pcode)
          : undefined;
      if (
        !pcode ||
        !canBeHomeArea(pcode) ||
        typeof item.labels?.primary !== "string" ||
        seen.has(pcode)
      )
        continue;
      seen.add(pcode);
      const utilityId = parseStoredUtilityId(item.utilityId);
      out.push({
        pcode,
        labels: item.labels,
        ...(utilityId ? { utilityId } : {}),
      });
    }
    return out.slice(0, MAX_PINNED_AREAS);
  } catch {
    return [];
  }
}

function writePins(list: HomeArea[]): boolean {
  try {
    window.localStorage.setItem(PINS_KEY, JSON.stringify(list));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(CHANGE));
  return true;
}

export function readPinnedAreas(): HomeArea[] {
  try {
    return parsePinnedAreas(window.localStorage.getItem(PINS_KEY));
  } catch {
    return [];
  }
}

export type PinResult = "added" | "exists" | "full" | "failed";

export function pinArea(area: HomeArea): PinResult {
  const list = readPinnedAreas();
  if (list.some((a) => a.pcode === area.pcode)) return "exists";
  if (!canBeHomeArea(area.pcode)) return "failed";
  if (list.length >= MAX_PINNED_AREAS) return "full";
  return writePins([...list, storedArea(area)]) ? "added" : "failed";
}

export function unpinArea(pcode: string): boolean {
  return writePins(readPinnedAreas().filter((a) => a.pcode !== pcode));
}

const pinsSnapshot = () => window.localStorage.getItem(PINS_KEY);

export function usePinnedAreas(): HomeArea[] {
  const raw = useSyncExternalStore(subscribe, pinsSnapshot, () => null);
  return useMemo(() => parsePinnedAreas(raw), [raw]);
}

export const SHOW_HOME_AREA = "beacon:show-home-area";
let showPending = false;
export function showHomeArea() {
  showPending = true;
  window.dispatchEvent(new Event(SHOW_HOME_AREA));
}
export function takeShowHomeArea(): boolean {
  const pending = showPending;
  showPending = false;
  return pending;
}
