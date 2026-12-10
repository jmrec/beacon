import { z } from "zod";

export const mappingResponseSchema = z.array(
  z.object({
    barangayid: z.number(),
    barangay: z.string(),
    municipality: z.string(),
    feeder: z.string(),
  }),
);
