import { z } from "zod";
import type { OutagePeriod } from "#/outages/types.ts";
import { DEFAULT_UTILITY_ID, listActiveUtilities } from "./utilities.ts";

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
  period: z
    .enum(["today", "this_week", "last_week"])
    .default("today")
    .catch("today"),
  u: z
    .string()
    .default(DEFAULT_UTILITY_ID)
    .transform((v) =>
      listActiveUtilities().some((x) => x.id === v) ? v : DEFAULT_UTILITY_ID,
    )
    .catch(DEFAULT_UTILITY_ID),
  scope: z.enum(["national"]).optional().catch(undefined),
});
