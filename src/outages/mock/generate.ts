import { en, Faker } from "@faker-js/faker";
import { normalizeFeederId } from "../adms/feeder.ts";
import type { FeederBarangayPair } from "../adms/types.ts";
import type { Advisory } from "../advisory/types.ts";

/** Real BENECO ids are small; mock ids start here so the two never collide. */
export const MOCK_ID_BASE = 900_000_000;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PHT_OFFSET = 8 * HOUR;

const UNSCHEDULED_CAUSES = [
  "Habagat: Strong winds and rain",
  "Habagat: Vegetation related",
  "Habagat: Strong winds. Line-to-line Fault.",
  "Vegetation related",
  "Lightning strike",
  "Transformer failure",
  "Broken primary pole",
  "Maintenance and repair.",
];

const MAINTENANCE_PURPOSES = [
  "Correction of leaning primary pole.",
  "Replacement of broken primary pole.",
  "Extension of primary line.",
  "Installation of sole-use distribution transformer.",
  "Relocation of leaning primary pole due to eroded base.",
  "Reconfiguration of primary assemblies and installation of insulators.",
  "Clearing of trees near the primary line.",
];

// "FEEDER_03A" -> "Feeder 3A", the way the feed spells it.
function rawFeeder(feeder: string): string {
  const numbered = /^(FEEDER|CIRCUIT)_0*(\d+)([A-Z]?)$/.exec(feeder);
  if (numbered) {
    const [, kind, digits, suffix] = numbered;
    return `${kind[0]}${kind.slice(1).toLowerCase()} ${digits}${suffix}`;
  }
  return "Dalicno";
}

const title = (text: string) =>
  text
    .toLowerCase()
    .replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

export function generateMockAdvisories(options: {
  pairs: readonly FeederBarangayPair[];
  now: Date;
  seed: number;
  days: number;
}): Advisory[] {
  const { pairs, now, seed, days } = options;
  const faker = new Faker({ locale: en });
  faker.seed(seed);

  const byFeeder = new Map<string, FeederBarangayPair[]>();
  for (const pair of pairs) {
    if (normalizeFeederId(rawFeeder(pair.feeder)) !== pair.feeder) continue;
    byFeeder.set(pair.feeder, [...(byFeeder.get(pair.feeder) ?? []), pair]);
  }
  const feeders = [...byFeeder.keys()].sort();
  if (feeders.length === 0) return [];

  // Barangays of one feeder, grouped by municipality, in BENECO's area format.
  function area(feeder: string): string {
    const served = byFeeder.get(feeder) ?? [];
    const munis = new Map<string, string[]>();
    for (const pair of served) {
      const names = munis.get(pair.municipality) ?? [];
      if (!names.includes(pair.barangay)) names.push(pair.barangay);
      munis.set(pair.municipality, names);
    }
    const chosen = faker.helpers.arrayElements(
      [...munis.entries()].sort(([a], [b]) => a.localeCompare(b)),
      { min: 1, max: Math.min(2, munis.size) },
    );
    return `${chosen
      .map(([muni, names]) => {
        const label = title(muni);
        const picked = faker.helpers.arrayElements(names, {
          min: 1,
          max: Math.min(5, names.length),
        });
        if (picked.length === 1 && faker.datatype.boolean(0.3)) {
          return `${label}: Whole of ${picked[0]}`;
        }
        const last = picked.length > 1 ? picked.pop() : undefined;
        const list = picked.join(", ");
        if (last === undefined) return `${label}: ${list}`;
        const tail = faker.datatype.boolean(0.4)
          ? `and parts of ${last}`
          : `and ${last}`;
        return `${label}: ${list}, ${tail}`;
      })
      .join("; ")}.`;
  }

  // Midnight PHT of the day containing `at`.
  const startOfDay = (at: number) =>
    Math.floor((at + PHT_OFFSET) / DAY) * DAY - PHT_OFFSET;

  const advisories: Advisory[] = [];
  function add(
    fields: Pick<Advisory, "kind" | "state" | "reason" | "consumers"> &
      Pick<Advisory, "startsAt" | "endsAt" | "restoredAheadAt">,
  ) {
    const feeder = faker.helpers.arrayElement(feeders);
    advisories.push({
      id: MOCK_ID_BASE + advisories.length,
      feederRaw: rawFeeder(feeder),
      feeder,
      area: area(feeder),
      timesConsistent: true,
      ...fields,
    });
  }

  const today = startOfDay(now.getTime());
  for (let d = -days; d <= 0; d++) {
    const day = today + d * DAY;
    const stormy = faker.datatype.boolean(0.15);
    const count = stormy
      ? faker.number.int({ min: 8, max: 14 })
      : faker.number.int({ min: 1, max: 5 });
    for (let i = 0; i < count; i++) {
      // Afternoon-heavy, and more likely when it rains.
      const hour = faker.helpers.weightedArrayElement([
        { weight: 1, value: faker.number.int({ min: 0, max: 5 }) },
        { weight: 3, value: faker.number.int({ min: 6, max: 11 }) },
        { weight: 5, value: faker.number.int({ min: 12, max: 18 }) },
        { weight: 2, value: faker.number.int({ min: 19, max: 23 }) },
      ]);
      const start =
        day + hour * HOUR + faker.number.int({ min: 0, max: 59 }) * 60_000;
      if (start >= now.getTime()) continue;
      const minutes = faker.helpers.weightedArrayElement([
        { weight: 5, value: faker.number.int({ min: 5, max: 45 }) },
        { weight: 4, value: faker.number.int({ min: 46, max: 180 }) },
        { weight: 1, value: faker.number.int({ min: 181, max: 720 }) },
      ]);
      const end = start + minutes * 60_000;
      const reason = stormy
        ? faker.helpers.arrayElement(UNSCHEDULED_CAUSES.slice(0, 3))
        : faker.helpers.arrayElement(UNSCHEDULED_CAUSES);
      add({
        kind: "unscheduled",
        state: end > now.getTime() ? "ongoing" : "restored",
        reason,
        consumers: null,
        startsAt: new Date(start),
        endsAt: end > now.getTime() ? null : new Date(end),
      });
    }
  }

  // A few that began in the last hours and are still out.
  for (let i = faker.number.int({ min: 3, max: 5 }); i > 0; i--) {
    add({
      kind: "unscheduled",
      state: "ongoing",
      reason: faker.helpers.arrayElement(UNSCHEDULED_CAUSES),
      consumers: null,
      startsAt: new Date(
        now.getTime() - faker.number.int({ min: 10, max: 300 }) * 60_000,
      ),
      endsAt: null,
    });
  }

  // The feed says restored at a time that is still ahead (shown as ongoing).
  for (let i = 0; i < 2; i++) {
    add({
      kind: "unscheduled",
      state: "ongoing",
      reason: faker.helpers.arrayElement(UNSCHEDULED_CAUSES),
      consumers: null,
      startsAt: new Date(now.getTime() - 60 * 60_000),
      endsAt: null,
      restoredAheadAt: new Date(
        now.getTime() + faker.number.int({ min: 30, max: 120 }) * 60_000,
      ),
    });
  }

  // Maintenance running right now.
  add({
    kind: "scheduled",
    state: "scheduled",
    reason: faker.helpers.arrayElement(MAINTENANCE_PURPOSES),
    consumers: faker.number.int({ min: 80, max: 5000 }),
    startsAt: new Date(now.getTime() - HOUR),
    endsAt: new Date(now.getTime() + 3 * HOUR),
  });

  // Maintenance: 8:00-17:00 style windows, some cancelled, some still ahead.
  for (let d = -days; d <= 5; d++) {
    const day = today + d * DAY;
    const count = d > 0 ? 2 : faker.number.int({ min: 0, max: 2 });
    for (let i = 0; i < count; i++) {
      const startHour = faker.helpers.arrayElement([8, 9, 9, 10]);
      const endHour = startHour + faker.number.int({ min: 4, max: 8 });
      add({
        kind: "scheduled",
        state: faker.datatype.boolean(0.15) ? "cancelled" : "scheduled",
        reason: faker.helpers.arrayElement(MAINTENANCE_PURPOSES),
        consumers: faker.number.int({ min: 80, max: 5000 }),
        startsAt: new Date(day + startHour * HOUR),
        endsAt: new Date(day + endHour * HOUR),
      });
    }
  }

  return advisories;
}
