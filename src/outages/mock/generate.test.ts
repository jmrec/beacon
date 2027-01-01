import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeFeederId } from "../adms/feeder.ts";
import mappingFixture from "../adms/fixtures/barangay-mapping.json";
import { BenecoMappingClient } from "../adms/mapping-client.ts";
import { mappingResponseSchema } from "../adms/schema.ts";
import type { Advisory } from "../advisory/types.ts";
import { buildReference, matchAdvisory } from "../areas/reach.ts";
import { OverlayService } from "../overlay.ts";
import { InMemoryOutageStore } from "../store/memory-store.ts";
import { SqliteOutageStore } from "../store/sqlite-store.ts";
import { generateMockAdvisories, MOCK_ID_BASE } from "./generate.ts";
import { existingAdvisories } from "./guard.ts";

// These tests exercise the feeder path; BENECO itself is now a non-feeder source.
vi.mock("../utilities.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utilities.ts")>();
  return {
    ...actual,
    getUtility: (id: string) => {
      const utility = actual.getUtility(id);
      return utility && id === "beneco"
        ? {
            ...utility,
            capabilities: { ...utility.capabilities, feeders: true },
          }
        : utility;
    },
  };
});

const NOW = new Date("2026-11-28T05:00:00Z");
const pairs = await new BenecoMappingClient({
  url: "http://test.invalid/map",
  fetch: async () => Response.json(mappingResponseSchema.parse(mappingFixture)),
}).fetchPairs();
const make = (seed = 1) =>
  generateMockAdvisories({ pairs, now: NOW, seed, days: 28 });

describe("generateMockAdvisories", () => {
  it("is deterministic per seed", () => {
    expect(make(7)).toEqual(make(7));
    const later = new Date(NOW.getTime() + 3_600_000);
    const at = (now: Date) =>
      generateMockAdvisories({ pairs, now, seed: 7, days: 28 });
    expect(at(later)).toEqual(at(later));
    expect(at(later)).not.toEqual(at(NOW));
    expect(make(7)).not.toEqual(make(8));
  });

  it("uses reserved, unique ids and feeders the feed spelling normalises back", () => {
    const advisories = make();
    expect(new Set(advisories.map((a) => a.id)).size).toBe(advisories.length);
    for (const a of advisories) {
      expect(a.id).toBeGreaterThanOrEqual(MOCK_ID_BASE);
      expect(normalizeFeederId(a.feederRaw)).toBe(a.feeder);
    }
  });

  it("has valid times, ongoing outages now, and scheduled ones ahead", () => {
    const advisories = make();
    for (const a of advisories) {
      expect(a.timesConsistent).toBe(true);
      if (a.startsAt && a.endsAt) {
        expect(a.endsAt.getTime()).toBeGreaterThan(a.startsAt.getTime());
      }
      if (a.state === "ongoing") {
        expect(a.endsAt).toBeNull();
        expect(a.startsAt?.getTime()).toBeLessThan(NOW.getTime());
      }
      if (a.state === "restored") {
        expect(a.endsAt?.getTime()).toBeLessThanOrEqual(NOW.getTime());
      }
    }
    expect(
      advisories.filter((a) => a.state === "ongoing").length,
    ).toBeGreaterThan(2);
    expect(
      advisories.filter(
        (a) =>
          a.kind === "scheduled" &&
          (a.startsAt?.getTime() ?? 0) > NOW.getTime(),
      ).length,
    ).toBeGreaterThan(2);
    expect(advisories.some((a) => a.state === "cancelled")).toBe(true);
    expect(
      advisories.filter(
        (a) =>
          a.restoredAheadAt && a.restoredAheadAt > NOW && a.state === "ongoing",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      advisories.some(
        (a) =>
          a.kind === "scheduled" &&
          a.state === "scheduled" &&
          a.startsAt &&
          a.endsAt &&
          a.startsAt <= NOW &&
          a.endsAt > NOW,
      ),
    ).toBe(true);
  });

  it("writes areas the matcher resolves completely", () => {
    const reference = buildReference(pairs);
    for (const seed of [1, 2, 3]) {
      for (const a of make(seed)) {
        const match = matchAdvisory(reference, a);
        expect(match?.complete, `${a.feeder}: ${a.area}`).toBe(true);
      }
    }
  });

  it("places on the overlay", async () => {
    const store = new InMemoryOutageStore();
    await store.savePairs({ pairs, refreshedAt: NOW });
    await store.upsertAdvisories(make());
    const overlay = new OverlayService({ store, clock: { now: () => NOW } });
    const outages = await overlay.getOverlay("this_week");
    expect(outages.some((o) => o.ongoing)).toBe(true);
    expect(outages.every((o) => o.placedBy === "rules")).toBe(true);
  });
});

describe("existingAdvisories", () => {
  const real = (overrides: Partial<Advisory>): Advisory => ({
    id: 5,
    kind: "scheduled",
    state: "cancelled",
    feederRaw: "Feeder 1",
    feeder: "FEEDER_01",
    area: "x",
    reason: "r",
    consumers: null,
    startsAt: null,
    endsAt: null,
    timesConsistent: true,
    ...overrides,
  });
  const seeded = async (...advisories: Advisory[]) => {
    const file = join(mkdtempSync(join(tmpdir(), "mock-")), "t.db");
    const store = new SqliteOutageStore(file);
    await store.upsertAdvisories(advisories);
    store.close();
    return file;
  };

  it("finds a real advisory even with no start time and no open state", async () => {
    expect(existingAdvisories(await seeded(real({})))).toEqual({
      real: true,
      mock: false,
    });
  });

  it("tells mock rows from real ones and ignores a missing file", async () => {
    expect(
      existingAdvisories(await seeded(real({ id: MOCK_ID_BASE }))),
    ).toEqual({ real: false, mock: true });
    expect(existingAdvisories("/nonexistent/x.db")).toEqual({
      real: false,
      mock: false,
    });
  });
});
