import { z } from "zod";
import utilitiesJson from "../data/utilities.json";
import { isPsgc } from "../lib/psgc.ts";

export const DEFAULT_UTILITY_ID = "beneco";

/** Internal sentinel for querying every active utility (the no-selection scope). */
export const ALL_UTILITIES_ID = "*";

const utilityCapabilitiesSchema = z.object({
  feeders: z.boolean(),
  unscheduled: z.boolean(),
});

export type UtilityCapabilities = z.infer<typeof utilityCapabilitiesSchema>;

export const utilityConfigSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/, "must be a lowercase slug"),
    name: z.string().min(1),
    shortName: z.string().min(1),
    sourceType: z.enum(["beneco-adms", "brownoutba", "html"]),
    providerSlug: z
      .string()
      .regex(/^[a-z0-9-]+$/, "must be a lowercase slug")
      .optional(),
    municipalities: z
      .array(z.string().refine(isPsgc, "must be a 10-digit PSGC"))
      .min(1),
    capabilities: utilityCapabilitiesSchema,
    schedule: z.string().min(1),
    active: z.boolean(),
    provenance: z.object({
      source: z.string().min(1),
      verifiedAt: z.string().min(1),
      notes: z.string().optional(),
    }),
  })
  .superRefine((utility, ctx) => {
    if (utility.sourceType === "brownoutba" && !utility.providerSlug) {
      ctx.addIssue({
        code: "custom",
        path: ["providerSlug"],
        message: "required when sourceType is brownoutba",
      });
    }
  });

export type UtilityConfig = z.infer<typeof utilityConfigSchema>;

const utilities: readonly UtilityConfig[] = z
  .array(utilityConfigSchema)
  .parse(utilitiesJson);

export function loadUtilities(): UtilityConfig[] {
  return [...utilities];
}

export function getUtility(id: string): UtilityConfig | undefined {
  return utilities.find((utility) => utility.id === id);
}

/**
 * How much of a utility's unscheduled outages its source reports. "complete"
 * sources log every outage, so silence means power was on. "partial" sources
 * only relay what was posted publicly, so silence means nothing.
 */
export type OutageRecord = "complete" | "partial";

export function outageRecordOf(utilityId: string): OutageRecord {
  return getUtility(utilityId)?.sourceType === "beneco-adms"
    ? "complete"
    : "partial";
}

/**
 * Sources Beacon has stopped polling, and since when. Their saved history stays
 * available, but nothing newer is known. Delete a line to resume polling.
 */
const PAUSED_SOURCES: Partial<Record<UtilityConfig["sourceType"], Date>> = {
  // No permission yet to collect brownoutba.com's data.
  brownoutba: new Date("2027-01-02T21:30:00+08:00"),
};

/** When updates stopped for this utility, or null while it is still polled. */
export function updatesPausedSince(utilityId: string | undefined): Date | null {
  const utility = utilityId ? getUtility(utilityId) : undefined;
  return utility ? (PAUSED_SOURCES[utility.sourceType] ?? null) : null;
}

/** True when none of these utilities is being polled. */
export function allUpdatesPaused(utilityIds: readonly string[]): boolean {
  return (
    utilityIds.length > 0 &&
    utilityIds.every((id) => updatesPausedSince(id) !== null)
  );
}

export function filterActiveUtilities(
  list: readonly UtilityConfig[],
): UtilityConfig[] {
  return list.filter((utility) => utility.active);
}

export function listActiveUtilities(): UtilityConfig[] {
  return filterActiveUtilities(utilities);
}

/** Active utilities whose source is not paused. */
export function listPolledUtilities(): UtilityConfig[] {
  return listActiveUtilities().filter(
    (utility) => updatesPausedSince(utility.id) === null,
  );
}
