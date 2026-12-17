export const CAUSE_CATEGORIES = [
  {
    id: "transient_fault",
    label: "Transient fault",
    group: "fault",
    hint: "momentary or transient trip, tripping, patrol after a trip",
  },
  {
    id: "vegetation",
    label: "Vegetation",
    group: "fault",
    hint: "trees, branches, vines or cogon grass touching lines",
  },
  {
    id: "animal_contact",
    label: "Animal contact",
    group: "fault",
    hint: "birds, crows, snakes, rats, squirrels or other animals on lines",
  },
  {
    id: "equipment_failure",
    label: "Equipment failure",
    group: "fault",
    hint: "busted transformer, burnt jumper, damaged protective device, fused link, sparking or shorted line",
  },
  {
    id: "external_damage",
    label: "External damage",
    group: "fault",
    hint: "bumped poles, fire, construction or road works hitting lines, electrocution incidents",
  },
  {
    id: "repair_maintenance",
    label: "Repair and maintenance",
    group: "work",
    hint: "planned or ongoing repair, replacement of parts, maintenance, inspection",
  },
  {
    id: "relocation",
    label: "Relocation of poles and lines",
    group: "work",
    hint: "moving poles or lines, often for road widening or construction",
  },
  {
    id: "upgrade_installation",
    label: "Upgrades and new installations",
    group: "work",
    hint: "new or converted transformers, line extensions, uprating, reconfiguration, load splitting, right-of-way clearing",
  },
  {
    id: "other",
    label: "Other",
    group: "fault",
    hint: "fits none of the above",
  },
] as const;

export type CauseId = (typeof CAUSE_CATEGORIES)[number]["id"];

export const CAUSE_IDS = CAUSE_CATEGORIES.map((c) => c.id) as [
  CauseId,
  ...CauseId[],
];

export const causeCategory = (id: string) =>
  CAUSE_CATEGORIES.find((c) => c.id === id);

export function normalizeCause(reason: string): {
  key: string;
  label: string;
  shouty: boolean;
} {
  const text = reason.replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (!text) return { key: "unknown", label: "Unknown", shouty: false };
  const shouty = text === text.toUpperCase();
  const label = text
    .split(" ")
    .map((word) =>
      !shouty && word.length > 1 && /^[A-Z]+$/.test(word)
        ? word
        : word.toLowerCase(),
    )
    .join(" ");
  return {
    key: text.toLowerCase(),
    label: label[0].toUpperCase() + label.slice(1),
    shouty,
  };
}
