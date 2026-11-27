import { z } from "zod";

const geometrySchema = z.object({
  type: z.enum(["Polygon", "MultiPolygon"]),
  coordinates: z.array(z.unknown()),
});

export const admsResponseSchema = z.object({
  features: z.array(
    z.object({
      geometry: geometrySchema.nullable(),
      properties: z.object({
        feederids: z.array(z.string()).default([]),
        affected_consumers: z.number().default(0),
        outage_details: z
          .array(z.object({ updated_at: z.string().nullish() }))
          .default([]),
      }),
    }),
  ),
  barangays: z
    .object({
      features: z.array(
        z.object({
          properties: z.object({
            municipality: z.string(),
            barangay: z.string(),
            affected_consumers: z.number(),
            overlap_area_m2: z.number(),
          }),
        }),
      ),
    })
    .optional(),
});

export type AdmsResponse = z.infer<typeof admsResponseSchema>;

export const mappingResponseSchema = z.array(
  z.object({
    barangayid: z.number(),
    barangay: z.string(),
    municipality: z.string(),
    feeder: z.string(),
  }),
);
