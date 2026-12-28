import { useMemo, useSyncExternalStore } from "react";
import {
  areaLevelOfPsgc,
  normalizeLegacyPcode,
  pcodeAtLevel,
} from "#/lib/psgc.ts";
import type { AreaLabels } from "./sheet.ts";

export interface HomeArea {
  pcode: string;
  labels: AreaLabels;
  utilityId?: string;
}

export function homeAreaUtilityId(area: HomeArea): string {
  return area.utilityId ?? "beneco";
}

export function isAreaForUtility(area: HomeArea, utilityId: string): boolean {
  return homeAreaUtilityId(area) === utilityId;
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

export interface AreaChoice extends HomeArea {
  kind: "barangay" | "municipality";
  aliases: string[];
}

export function areaChoices(
  barangays: readonly {
    name: string;
    benecoName: string;
    municipality: string;
    pcode?: string;
  }[],
): AreaChoice[] {
  const municipalities = new Map<string, AreaChoice>();
  const out: AreaChoice[] = [];
  for (const b of barangays) {
    if (
      !b.pcode ||
      areaLevelOfPsgc(normalizeLegacyPcode(b.pcode) ?? b.pcode) !== "barangay"
    )
      continue;
    out.push({
      kind: "barangay",
      pcode: b.pcode,
      labels: { primary: b.name, secondary: b.municipality },
      aliases: [b.benecoName],
    });
    const city = pcodeAtLevel(b.pcode, "city");
    if (!city) continue;
    if (!municipalities.has(city)) {
      municipalities.set(city, {
        kind: "municipality",
        pcode: city,
        labels: { primary: b.municipality },
        aliases: [],
      });
    }
  }
  return [...municipalities.values(), ...out];
}

const fold = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function findAreas(
  choices: readonly AreaChoice[],
  query: string,
  limit = 8,
): AreaChoice[] {
  const q = fold(query);
  if (!q) return [];
  const ranked = choices.flatMap((choice) => {
    const names = [choice.labels.primary, ...choice.aliases].map(fold);
    const place = fold(choice.labels.secondary ?? "");
    const bonus = choice.kind === "municipality" ? 0 : 0.5;
    if (names.some((n) => n.startsWith(q))) return [{ choice, rank: bonus }];
    if (names.some((n) => n.includes(q))) return [{ choice, rank: 2 + bonus }];
    if (`${names[0]} ${place}`.includes(q)) return [{ choice, rank: 4 }];
    return [];
  });
  return ranked
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((r) => r.choice);
}

export function canBeHomeArea(pcode: string): boolean {
  const level = areaLevelOfPsgc(pcode);
  return level === "barangay" || level === "city";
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
