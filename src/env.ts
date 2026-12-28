import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    SERVER_URL: z.url().optional(),
    SQLITE_FILE: z.string().optional(),
    BACKUP_S3_ENDPOINT: z.url().optional(),
    BACKUP_S3_BUCKET: z.string().optional(),
    BACKUP_S3_REGION: z.string().default("auto"),
    BACKUP_S3_ACCESS_KEY_ID: z.string().optional(),
    BACKUP_S3_SECRET_ACCESS_KEY: z.string().optional(),

    BENECO_UNSCHEDULED_OUTAGE_URL: z
      .url()
      .default("https://api.beneco.com.ph/wballoutages.php"),
    BENECO_SCHEDULED_OUTAGE_URL: z
      .url()
      .default("https://api.beneco.com.ph/wbscheduledoutages.php"),
    BENECO_UNSCHEDULED_PERIOD: z
      .enum(["today", "this_week", "last_week"])
      .default("today"),
    BENECO_SCHEDULED_PERIOD: z
      .enum(["today", "this_week", "last_week"])
      .default("today"),
    BENECO_BARANGAY_MAPPING_URL: z
      .url()
      .default("https://api.beneco.com.ph/cwp/barangay.php"),
    /** Stop polling BENECO (and the area AI); serve the store as it stands. */
    BENECO_FEED_FROZEN: z
      .enum(["true", "false", "1", "0"])
      .default("false")
      .transform((v) => v === "true" || v === "1"),
    BENECO_AREA_CONCURRENCY: z.coerce.number().int().min(1).max(8).optional(),
    GEO_BUNDLE_BASE_URL: z
      .url()
      .default(
        "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024",
      ),
  },

  clientPrefix: "VITE_",

  client: {
    VITE_APP_TITLE: z.string().min(1).optional(),
    VITE_BOUNDARY_PMTILES_URL: z
      .url()
      .default(
        "https://assets.jmrecondo.com/ph-administrative-boundaries/q2-2024/PH_Adm_Boundaries.pmtiles",
      ),
  },

  runtimeEnv: {
    ...import.meta.env,
    ...(typeof process === "undefined" ? {} : process.env),
  },

  emptyStringAsUndefined: true,
});
