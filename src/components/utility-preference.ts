import { createStore, useSelector } from "@tanstack/react-store";
import { getUtility, listActiveUtilities } from "#/outages/utilities.ts";

const KEY = "beacon:utility";

export const ALL_UTILITIES_LABEL = "All utilities";

export interface UtilityPreference {
  utilityId: string | null;
  hydrated: boolean;
}

export type UtilityGateState = "loading" | "saved" | "all" | "ready";

export const utilityPreference = createStore<UtilityPreference>({
  utilityId: null,
  hydrated: false,
});

export function isSelectableUtility(id: unknown): id is string {
  return (
    typeof id === "string" &&
    listActiveUtilities().some((utility) => utility.id === id)
  );
}

export function parseStoredUtility(raw: string | null): string | null {
  return isSelectableUtility(raw) ? raw : null;
}

function readStoredUtility(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return parseStoredUtility(window.localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function hydrateUtilityPreference() {
  if (utilityPreference.state.hydrated) return;
  utilityPreference.setState((prev) => ({
    ...prev,
    utilityId: readStoredUtility(),
    hydrated: true,
  }));
}

/** Saves an explicit choice. A blocked localStorage still leaves a session choice. */
export function rememberUtility(id: string): boolean {
  if (!isSelectableUtility(id)) return false;
  utilityPreference.setState((prev) => ({
    ...prev,
    utilityId: id,
    hydrated: true,
  }));
  try {
    window.localStorage.setItem(KEY, id);
    return true;
  } catch {
    return false;
  }
}

/** Clears the saved choice so the app opens on All utilities. */
export function rememberAllUtilities(): boolean {
  utilityPreference.setState((prev) => ({
    ...prev,
    utilityId: null,
    hydrated: true,
  }));
  try {
    window.localStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

export function useUtilityPreference(): UtilityPreference {
  return useSelector(utilityPreference);
}

/**
 * A valid URL utility is authoritative. Otherwise wait for the browser read,
 * then restore the saved choice or fall back to All utilities.
 */
export function utilityGateState(
  routeUtility: string,
  preference: UtilityPreference,
): UtilityGateState {
  if (getUtility(routeUtility)) return "ready";
  if (!preference.hydrated) return "loading";
  if (isSelectableUtility(preference.utilityId)) return "saved";
  return "all";
}
