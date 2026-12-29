import { createStore, useSelector } from "@tanstack/react-store";
import type { AdminLevel } from "./benguet-map.ts";

// Module-level, so never write to it on the server.
export interface MapSettings {
  showBaseMap: boolean;
  showBoundaries: boolean;
  showResolvedOutages: boolean;
  activeLevel: AdminLevel;
  nationalLevel: AdminLevel;
  legendOpen: boolean;
}

const KEY = "beacon:map-settings";
const ADMIN_LEVELS = new Set<AdminLevel>(["barangay", "city", "province"]);

export const DEFAULT_MAP_SETTINGS: MapSettings = {
  showBaseMap: true,
  showBoundaries: true,
  showResolvedOutages: true,
  activeLevel: "barangay",
  nationalLevel: "city",
  legendOpen: false,
};

export function parseMapSettings(raw: string | null): MapSettings {
  if (!raw) return DEFAULT_MAP_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out = { ...DEFAULT_MAP_SETTINGS };
    for (const key of [
      "showBaseMap",
      "showBoundaries",
      "showResolvedOutages",
      "legendOpen",
    ] as const) {
      if (typeof parsed[key] === "boolean") {
        out[key] = parsed[key];
      }
    }
    if (
      typeof parsed.activeLevel === "string" &&
      ADMIN_LEVELS.has(parsed.activeLevel as AdminLevel)
    ) {
      out.activeLevel = parsed.activeLevel as AdminLevel;
    }
    if (
      typeof parsed.nationalLevel === "string" &&
      ADMIN_LEVELS.has(parsed.nationalLevel as AdminLevel)
    ) {
      out.nationalLevel = parsed.nationalLevel as AdminLevel;
    }
    return out;
  } catch {
    return DEFAULT_MAP_SETTINGS;
  }
}

export const mapSettings = createStore<MapSettings>(DEFAULT_MAP_SETTINGS);

let hydrated = false;

/** Load saved map settings once on the client, then persist future changes. */
export function hydrateMapSettings(): void {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    mapSettings.setState(() =>
      parseMapSettings(window.localStorage.getItem(KEY)),
    );
  } catch {
    // Storage can be blocked; keep defaults.
  }
  mapSettings.subscribe((value) => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(value));
    } catch {
      // Storage can be full or blocked; the setting still applies.
    }
  });
}

export function useMapSettings(): MapSettings {
  return useSelector(mapSettings);
}

export function setMapSetting<K extends keyof MapSettings>(
  key: K,
  value: MapSettings[K] | ((prev: MapSettings[K]) => MapSettings[K]),
) {
  mapSettings.setState((prev) => ({
    ...prev,
    [key]:
      typeof value === "function"
        ? (value as (p: MapSettings[K]) => MapSettings[K])(prev[key])
        : value,
  }));
}
