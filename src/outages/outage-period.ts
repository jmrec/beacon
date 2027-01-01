import { z } from "zod";
import type { OutagePeriod } from "#/outages/types.ts";
import { isValidDateString } from "./outage-range.ts";
import { listActiveUtilities } from "./utilities.ts";

export const NO_UTILITY_ID = "";

export const PERIOD_OPTIONS: { value: OutagePeriod; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "this_week", label: "This Week" },
  { value: "last_week", label: "Last Week" },
];

export const getPeriodLabel = (period: OutagePeriod): string => {
  const option = PERIOD_OPTIONS.find((o) => o.value === period);
  return option ? option.label : period;
};

export const periodSearchSchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidDateString, "Invalid calendar date")
    .optional()
    .catch(undefined),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine(isValidDateString, "Invalid calendar date")
    .optional()
    .catch(undefined),
  range: z.literal("all").optional().catch(undefined),
  u: z
    .string()
    .default(NO_UTILITY_ID)
    .transform((v) =>
      listActiveUtilities().some((x) => x.id === v) ? v : NO_UTILITY_ID,
    )
    .catch(NO_UTILITY_ID),
  scope: z.enum(["national"]).optional().catch(undefined),
});
