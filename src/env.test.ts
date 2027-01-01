import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEYS = [
  "BENECO_FEED_FROZEN",
  "BENECO_AREA_CONCURRENCY",
  "GEO_BUNDLE_BASE_URL",
  "SQLITE_FILE",
] as const;

const original = new Map<string, string | undefined>();
const mutableEnv = process.env as Record<string, string | undefined>;

beforeEach(() => {
  for (const key of KEYS) {
    original.set(key, mutableEnv[key]);
    delete mutableEnv[key];
  }
  vi.resetModules();
});

afterEach(() => {
  for (const key of KEYS) {
    const value = original.get(key);
    if (value === undefined) delete mutableEnv[key];
    else mutableEnv[key] = value;
  }
  original.clear();
  vi.resetModules();
});

async function loadEnv(
  overrides: Partial<Record<(typeof KEYS)[number], string>>,
) {
  for (const [key, value] of Object.entries(overrides)) {
    mutableEnv[key] = value;
  }
  vi.resetModules();
  const { env } = await import("./env.ts");
  return env;
}

describe("env validation", () => {
  it("parses frozen flags for true and 1 values", async () => {
    expect(
      (await loadEnv({ BENECO_FEED_FROZEN: "1" })).BENECO_FEED_FROZEN,
    ).toBe(true);
    expect(
      (await loadEnv({ BENECO_FEED_FROZEN: "true" })).BENECO_FEED_FROZEN,
    ).toBe(true);
    expect(
      (await loadEnv({ BENECO_FEED_FROZEN: "false" })).BENECO_FEED_FROZEN,
    ).toBe(false);
    expect(
      (await loadEnv({ BENECO_FEED_FROZEN: "0" })).BENECO_FEED_FROZEN,
    ).toBe(false);
    await expect(loadEnv({ BENECO_FEED_FROZEN: "yes" })).rejects.toThrow();
  });

  it("defaults the geo bundle base URL to the Q2 2024 assets", async () => {
    const env = await loadEnv({});
    expect(env.GEO_BUNDLE_BASE_URL).toBe(
      "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024",
    );
  });

  it("bounds area concurrency between 1 and 8", async () => {
    expect(
      (await loadEnv({ BENECO_AREA_CONCURRENCY: "8" })).BENECO_AREA_CONCURRENCY,
    ).toBe(8);
    await expect(loadEnv({ BENECO_AREA_CONCURRENCY: "9" })).rejects.toThrow();
    await expect(loadEnv({ BENECO_AREA_CONCURRENCY: "0" })).rejects.toThrow();
  });

  it("treats empty environment strings as undefined", async () => {
    const env = await loadEnv({ SQLITE_FILE: "" });
    expect(env.SQLITE_FILE).toBeUndefined();
  });
});
