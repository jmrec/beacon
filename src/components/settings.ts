import { createStore, useSelector } from "@tanstack/react-store";

export interface Settings {
  fitOnOutageHover: boolean;
  fitOnAreaHover: boolean;
  fitOnAreaClick: boolean;
  fitOnMapOpen: boolean;
}

const KEY = "beacon:settings";

export const DEFAULT_SETTINGS: Settings = {
  fitOnOutageHover: true,
  fitOnAreaHover: false,
  fitOnAreaClick: true,
  fitOnMapOpen: true,
};

export function parseSettings(raw: string | null): Settings {
  if (!raw) return DEFAULT_SETTINGS;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      if (typeof parsed[key] === typeof DEFAULT_SETTINGS[key]) {
        out[key] = parsed[key] as Settings[typeof key];
      }
    }
    return out;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function load(): Settings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    return parseSettings(window.localStorage.getItem(KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export const settings = createStore<Settings>(load());

if (typeof window !== "undefined") {
  settings.subscribe((value) => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(value));
    } catch {
      // Storage can be full or blocked; the setting still applies.
    }
  });
}

export function useSettings(): Settings {
  return useSelector(settings);
}

export function setSetting<K extends keyof Settings>(
  key: K,
  value: Settings[K],
) {
  settings.setState((prev) => ({ ...prev, [key]: value }));
}
