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

export function filterActiveUtilities(
  list: readonly UtilityConfig[],
): UtilityConfig[] {
  return list.filter((utility) => utility.active);
}

export function listActiveUtilities(): UtilityConfig[] {
  return filterActiveUtilities(utilities);
}
