import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hydrateUtilityPreference,
  parseStoredUtility,
  rememberAllUtilities,
  rememberUtility,
  type UtilityPreference,
  utilityGateState,
  utilityPreference,
} from "./utility-preference.ts";

const KEY = "beacon:utility";
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  utilityPreference.setState(() => ({ utilityId: null, hydrated: false }));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("utility preference", () => {
  it("accepts only active utilities as stored values", () => {
    expect(parseStoredUtility("aleco")).toBe("aleco");
    expect(parseStoredUtility("beneco")).toBe("beneco");
    expect(parseStoredUtility("not-a-utility")).toBeNull();
    expect(parseStoredUtility("")).toBeNull();
    expect(parseStoredUtility(null)).toBeNull();
  });

  it("hydrates once from localStorage", () => {
    stored.set(KEY, "aleco");
    expect(utilityPreference.state).toEqual({
      utilityId: null,
      hydrated: false,
    });

    hydrateUtilityPreference();
    expect(utilityPreference.state).toEqual({
      utilityId: "aleco",
      hydrated: true,
    });

    stored.set(KEY, "beneco");
    hydrateUtilityPreference();
    expect(utilityPreference.state.utilityId).toBe("aleco");
  });

  it("treats a stale saved utility as no choice", () => {
    stored.set(KEY, "removed-utility");
    hydrateUtilityPreference();
    expect(utilityPreference.state).toEqual({
      utilityId: null,
      hydrated: true,
    });
  });

  it("treats an unavailable window as no saved choice", () => {
    vi.stubGlobal("window", undefined);
    hydrateUtilityPreference();
    expect(utilityPreference.state).toEqual({
      utilityId: null,
      hydrated: true,
    });
  });

  it("falls back to no choice when localStorage throws", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
      },
    });
    hydrateUtilityPreference();
    expect(utilityPreference.state).toEqual({
      utilityId: null,
      hydrated: true,
    });
  });

  it("saves an explicit active choice", () => {
    expect(rememberUtility("aleco")).toBe(true);
    expect(stored.get(KEY)).toBe("aleco");
    expect(utilityPreference.state).toEqual({
      utilityId: "aleco",
      hydrated: true,
    });
    expect(rememberUtility("missing")).toBe(false);
    expect(stored.get(KEY)).toBe("aleco");
  });

  it("clears the saved choice for All utilities", () => {
    stored.set(KEY, "aleco");
    hydrateUtilityPreference();
    expect(rememberAllUtilities()).toBe(true);
    expect(stored.has(KEY)).toBe(false);
    expect(utilityPreference.state).toEqual({
      utilityId: null,
      hydrated: true,
    });
  });

  it("keeps the session choice when localStorage is blocked", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(rememberUtility("aleco")).toBe(false);
    expect(utilityPreference.state.utilityId).toBe("aleco");
  });

  it("uses an explicit URL utility before hydration completes", () => {
    expect(
      utilityGateState("aleco", { utilityId: null, hydrated: false }),
    ).toBe("ready");
  });

  it("waits before restoring or falling back to All utilities", () => {
    const loading: UtilityPreference = { utilityId: null, hydrated: false };
    expect(utilityGateState("", loading)).toBe("loading");
    expect(utilityGateState("", { utilityId: "aleco", hydrated: true })).toBe(
      "saved",
    );
    expect(utilityGateState("", { utilityId: null, hydrated: true })).toBe(
      "all",
    );
    expect(
      utilityGateState("not-a-utility", { utilityId: null, hydrated: true }),
    ).toBe("all");
  });
});
