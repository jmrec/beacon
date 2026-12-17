import { createStore, useSelector } from "@tanstack/react-store";
import type { AdminLevel } from "./benguet-map.ts";

// Module-level, so never write to it on the server.
export interface MapSettings {
  showBaseMap: boolean;
  showBoundaries: boolean;
  showResolvedOutages: boolean;
  activeLevel: AdminLevel;
  legendOpen: boolean;
}

export const mapSettings = createStore<MapSettings>({
  showBaseMap: false,
  showBoundaries: true,
  showResolvedOutages: true,
  activeLevel: "barangay",
  legendOpen: false,
});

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
