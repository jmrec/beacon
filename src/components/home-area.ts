import { useMemo, useSyncExternalStore } from "react";
import { type AreaLabels, areaLevelOf, PCODE_LEN } from "./sheet.ts";

export interface HomeArea {
  pcode: string;
  labels: AreaLabels;
}

const KEY = "beacon:home-area";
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
    if (!b.pcode || areaLevelOf(b.pcode) !== "barangay") continue;
    out.push({
      kind: "barangay",
      pcode: b.pcode,
      labels: { primary: b.name, secondary: b.municipality },
      aliases: [b.benecoName],
    });
    const city = b.pcode.slice(0, PCODE_LEN.city);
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
  const level = areaLevelOf(pcode);
  return level === "barangay" || level === "city";
}

export function readHomeArea(): HomeArea | null {
  try {
    return parseHomeArea(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function saveHomeArea(area: HomeArea | null) {
  if (area) {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ pcode: area.pcode, labels: area.labels }),
    );
  } else {
    window.localStorage.removeItem(KEY);
  }
  window.dispatchEvent(new Event(CHANGE));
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
    if (typeof parsed.pcode !== "string" || !canBeHomeArea(parsed.pcode)) {
      return null;
    }
    if (typeof parsed.labels?.primary !== "string") return null;
    return { pcode: parsed.pcode, labels: parsed.labels };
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
