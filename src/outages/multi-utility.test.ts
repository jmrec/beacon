import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBrownoutbaHtml } from "../providers/brownoutba/parser.ts";
import type { Advisory } from "./advisory/types.ts";
import { AnalyticsService } from "./analytics.ts";
import {
  buildAllUtilitiesReference,
  buildUtilityReference,
  matchAdvisory,
  reachOf,
} from "./areas/reach.ts";
import { OutageFeedService } from "./feed-service.ts";
import { OverlayService } from "./overlay.ts";
import { InMemoryOutageStore } from "./store/memory-store.ts";
import { UptimeService } from "./uptime.ts";
import { ALL_UTILITIES_ID } from "./utilities.ts";

const NOW = new Date("2026-12-29T04:00:00Z");
const clock = { now: () => NOW };

const advisory = (
  utilityId: string,
  id: number,
  area: string,
  overrides: Partial<Advisory> = {},
): Advisory => ({
  id,
  kind: "scheduled",
  utilityId,
  state: "scheduled",
  feederRaw: "",
  feeder: null,
  area,
  reason: "maintenance",
  consumers: null,
  startsAt: new Date("2026-12-29T00:00:00Z"),
  endsAt: new Date("2026-12-29T12:00:00Z"),
  timesConsistent: true,
  ...overrides,
});

const alecoAdvisory = (overrides: Partial<Advisory> = {}): Advisory =>
  advisory("aleco", 1, "Daraga: Alobo, Anislag", overrides);

const benecoAdvisory = (overrides: Partial<Advisory> = {}): Advisory =>
  advisory("beneco", 10, "Baguio City", overrides);

const pcodesOf = (match: ReturnType<typeof matchAdvisory>) =>
  (match?.resolution.municipalities ?? []).flatMap((municipality) =>
    municipality.scope.kind === "included"
      ? municipality.scope.barangays.flatMap((b) => (b.pcode ? [b.pcode] : []))
      : [],
  );

describe("ALECO gazetteer-backed reference", () => {
  it("resolves an ALECO advisory with no feeder to Daraga barangays", () => {
    const reference = buildUtilityReference("aleco");
    expect(reference.mappedFeeders.size).toBe(0);
    expect(reference.barangays.some((b) => b.pcode === "0500503002")).toBe(
      true,
    );

    const match = matchAdvisory(reference, alecoAdvisory());
    expect(match?.complete).toBe(true);
    expect(pcodesOf(match).sort()).toEqual(["0500503002", "0500503003"]);
  });

  it("places an ALECO advisory on its barangays by rules", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([alecoAdvisory()]);
    const overlay = new OverlayService({ store, clock });

    const [outage] = await overlay.getOverlay("this_week", "aleco");
    expect(outage).toMatchObject({
      key: "aleco:scheduled:1",
      outageId: 1,
      placedBy: "rules",
    });
    const pcodes = outage.municipalities.flatMap((municipality) =>
      municipality.scope.kind === "included"
        ? municipality.scope.barangays.map((b) => b.pcode)
        : [],
    );
    expect(pcodes.sort()).toEqual(["0500503002", "0500503003"]);
  });

  it("treats bare municipality advisories as whole municipalities", async () => {
    const reference = buildUtilityReference("aleco");
    const camalig = reference.barangays.find((b) => b.pcode === "0500502001");
    const daraga = reference.barangays.find((b) => b.pcode === "0500503002");
    if (!camalig || !daraga) throw new Error("fixture barangays missing");

    const bare = alecoAdvisory({ area: "Camalig" });
    expect(reachOf(reference, bare, camalig)).toEqual({
      kind: "named",
      scope: { kind: "whole" },
    });
    expect(reachOf(reference, bare, daraga)).toEqual({ kind: "elsewhere" });

    const whole = alecoAdvisory({ area: "Whole of Camalig" });
    expect(reachOf(reference, whole, camalig)).toEqual({
      kind: "named",
      scope: { kind: "whole" },
    });
    expect(reachOf(reference, whole, daraga)).toEqual({ kind: "elsewhere" });

    const store = new InMemoryOutageStore();
    const ongoing = alecoAdvisory({
      kind: "unscheduled",
      state: "ongoing",
      area: "Camalig",
      endsAt: null,
    });
    await store.upsertAdvisories([ongoing]);
    const uptime = new UptimeService({ store, clock });

    const camaligUptime = await uptime.getBarangayUptime(
      "24h",
      "0500502001",
      "aleco",
    );
    expect(camaligUptime?.notices).toHaveLength(1);
    expect(camaligUptime?.notices[0].reach).toEqual({
      kind: "named",
      scope: { kind: "whole" },
    });

    const daragaUptime = await uptime.getBarangayUptime(
      "24h",
      "0500503002",
      "aleco",
    );
    expect(daragaUptime?.notices).toEqual([]);
  });

  it("serves ALECO barangays and an empty feeder report", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([alecoAdvisory()]);
    const uptime = new UptimeService({ store, clock });

    const barangays = await uptime.listBarangays("aleco");
    expect(barangays.length).toBe(720);
    expect(barangays.every((b) => b.pcode?.startsWith("05"))).toBe(true);
    expect(barangays).toContainEqual({
      id: 500503002,
      name: "Alobo",
      benecoName: "Alobo",
      municipality: "Daraga",
      pcode: "0500503002",
      feeders: [],
    });

    const report = await uptime.getUptime("7d", "aleco");
    expect(report.feeders).toEqual([]);
    expect(report.pairs).toEqual([]);
    expect(report.unmapped).toHaveLength(1);
  });

  it("scopes barangay uptime to the requested utility", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([alecoAdvisory()]);
    const uptime = new UptimeService({ store, clock });

    const aleco = await uptime.getBarangayUptime("24h", "0500503002", "aleco");
    expect(aleco).not.toBeNull();
    expect(aleco?.barangay.pcode).toBe("0500503002");
    expect(aleco?.notices).toHaveLength(1);
    expect(
      await uptime.getBarangayUptime("24h", "1401101001", "aleco"),
    ).toBeNull();
  });

  it("uses independent coverage starts per utility", async () => {
    const store = new InMemoryOutageStore();
    await store.extendCoverage(new Date("2026-12-01T00:00:00Z"), "beneco");
    await store.extendCoverage(new Date("2026-12-20T00:00:00Z"), "aleco");
    const uptime = new UptimeService({ store, clock });

    expect((await uptime.getUptime("7d", "beneco")).coverageStart).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    );
    expect((await uptime.getUptime("7d", "aleco")).coverageStart).toEqual(
      new Date("2026-12-20T00:00:00Z"),
    );
  });

  it("returns an empty reference for an unknown utility", () => {
    const reference = buildUtilityReference("unknown-coop", [
      {
        feeder: "FEEDER_03",
        barangayId: 1,
        barangay: "Asin",
        municipality: "BAGUIO CITY",
      },
    ]);
    expect(reference.barangays).toEqual([]);
    expect(reference.mappedFeeders.size).toBe(0);
    expect(reference.crosswalk.entries.size).toBe(0);
  });
});

describe("All utilities scope", () => {
  it("resolves advisories from every active utility in one reference", () => {
    const reference = buildAllUtilitiesReference();
    expect(reference.mappedFeeders.size).toBe(0);
    expect(matchAdvisory(reference, alecoAdvisory())?.complete).toBe(true);
    const beneco = matchAdvisory(reference, benecoAdvisory());
    expect(beneco?.complete).toBe(true);
    expect(beneco?.resolution.municipalities).toEqual([
      expect.objectContaining({ name: "Baguio City", pcode: "1430300000" }),
    ]);
  });

  it("loads, places, and attributes a feed across utilities", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([benecoAdvisory(), alecoAdvisory()]);
    const overlay = new OverlayService({ store, clock });

    const overlays = await overlay.getOverlay("today", ALL_UTILITIES_ID);
    expect(overlays.map((o) => o.key).sort()).toEqual([
      "aleco:scheduled:1",
      "scheduled:10",
    ]);
    expect(overlays.every((o) => o.placedBy === "rules")).toBe(true);

    const feed = await new OutageFeedService({ store, clock }).getFeed(
      "today",
      ALL_UTILITIES_ID,
    );
    expect(feed.scheduled.map((o) => o.utilityId).sort()).toEqual([
      "aleco",
      "beneco",
    ]);
  });

  it("aggregates analytics across utilities", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([benecoAdvisory(), alecoAdvisory()]);
    const analytics = new AnalyticsService({ store, clock });

    const report = await analytics.getAnalytics("7d", ALL_UTILITIES_ID);
    expect(report.totals.outages).toBe(2);
    expect(report.byFeeder).toEqual([]);
  });

  it("lists and reports barangays across all utilities", async () => {
    const store = new InMemoryOutageStore();
    await store.upsertAdvisories([benecoAdvisory(), alecoAdvisory()]);
    const uptime = new UptimeService({ store, clock });

    const barangays = await uptime.listBarangays(ALL_UTILITIES_ID);
    expect(barangays.some((b) => b.pcode === "0500503002")).toBe(true);
    expect(barangays.some((b) => b.pcode?.startsWith("14303"))).toBe(true);

    const alobo = await uptime.getBarangayUptime(
      "24h",
      "0500503002",
      ALL_UTILITIES_ID,
    );
    expect(alobo?.notices).toHaveLength(1);
    expect(alobo?.notices[0].utilityId).toBe("aleco");

    const baguio = barangays.find((b) => b.pcode?.startsWith("14303"));
    if (!baguio?.pcode) throw new Error("fixture barangay missing");
    const report = await uptime.getBarangayUptime(
      "24h",
      baguio.pcode,
      ALL_UTILITIES_ID,
    );
    expect(report?.notices).toHaveLength(1);
    expect(report?.notices[0].utilityId).toBe("beneco");
  });
});

describe("VECO brownoutba fixture resolution", () => {
  const fixture = readFileSync(
    new URL(
      "../providers/brownoutba/fixtures/advisories.html",
      import.meta.url,
    ),
    "utf8",
  );

  it("resolves Cebu province-header advisories to the right VECO barangays", () => {
    const advisories = parseBrownoutbaHtml(fixture, {
      providerSlug: "veco",
      utilityId: "veco",
      now: new Date("2026-12-28T00:00:00Z"),
    });
    const reference = buildUtilityReference("veco");
    const byArea = Object.fromEntries(
      advisories.map((advisory) => [
        advisory.area,
        pcodesOf(matchAdvisory(reference, advisory)),
      ]),
    );
    expect(byArea["Cebu: Ermita"]).toEqual(["0730600028"]);
    expect(byArea["Cebu: Pangdan"]).toEqual(["0702234020"]);
    expect(byArea["Cebu: Tunghaan"]).toEqual(["0702232016"]);
  });
});
