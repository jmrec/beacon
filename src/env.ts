import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    SERVER_URL: z.url().optional(),
    DATABASE_URL: z.string().optional(),
    VALKEY_URL: z.string().optional(),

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
    BENECO_ADMS_URL: z
      .url()
      .default("https://gis.beneco.com.ph/api/gis/adms/outages"),
    BENECO_BARANGAY_MAPPING_URL: z
      .url()
      .default("https://api.beneco.com.ph/cwp/barangay.php"),
    BENECO_AREA_CONCURRENCY: z.coerce.number().int().min(1).max(8).optional(),
    BENECO_AREA_TELEMETRY_FILE: z.string().optional(),
  },

  clientPrefix: "VITE_",

  client: {
    VITE_APP_TITLE: z.string().min(1).optional(),
    VITE_BOUNDARY_PMTILES_URL: z
      .url()
      .default(
        "https://assets.jmrecondo.com/ph-administrative-boundaries/benguet-mlt.pmtiles",
      ),
  },

  runtimeEnv: {
    ...import.meta.env,
    ...(typeof process === "undefined" ? {} : process.env),
  },

  emptyStringAsUndefined: true,
});
