import { z } from "zod";

const confidence = z
  .enum(["high", "medium", "low"])
  .describe(
    "Confidence level of the match: 'high' = verbatim match; 'medium' = matched via parts-of / parenthetical context / a loose spelling; 'low' = inferred with uncertainty.",
  );

//
// BARANGAY
//

export const BarangayScopeWireSchema = z
  .object({
    kind: z
      .enum(["whole", "partial", "included", "excluded"])
      .describe(
        "'whole' = all areas; 'partial' = some areas but none are specified by name; 'included' = only the named areas; 'excluded' = all areas except the named ones.",
      ),
    areas: z
      .array(z.string())

      .optional()
      .describe(
        "List of specific sitio/purok/sub-area names. Only provide when kind is 'included' or 'excluded'.",
      ),
  })
  .superRefine((s, ctx) => {
    const hasAreas = s.areas !== undefined && s.areas.length > 0;
    const requiresAreas = s.kind === "included" || s.kind === "excluded";

    if (requiresAreas && !hasAreas) {
      ctx.addIssue({
        code: "custom",
        path: ["areas"],
        message: `'${s.kind}' requires at least one area name`,
      });
    }
    if (!requiresAreas && s.areas !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["areas"],
        message: `'${s.kind}' must not specify areas`,
      });
    }
  });

export type BarangayScopeWire = z.infer<typeof BarangayScopeWireSchema>;

export const BarangayAffectWireSchema = z.object({
  id: z.number().int().describe("beneco.barangays.id"),
  name: z.string(),
  mention: z
    .string()
    .min(1)

    .describe("The words in the notice text that named this barangay"),
  pcode: z
    .string()

    .optional()
    .describe("Philippine barangay code, if any"),
  confidence,
  scope: BarangayScopeWireSchema,
});

export type BarangayAffectWire = z.infer<typeof BarangayAffectWireSchema>;

//
// MUNICIPALITY
//

export const MunicipalityScopeWireSchema = z
  .object({
    kind: z
      .enum(["whole", "partial", "included", "excluded"])
      .describe(
        "'whole' = all barangays affected; 'partial' = partly affected but not itemised; 'included' = only these barangays affected; 'excluded' = all barangays affected except these.",
      ),
    barangays: z
      .array(BarangayAffectWireSchema)

      .optional()
      .describe(
        "Barangays affected (kind=included) or not affected (kind=excluded). Only provide when kind is 'included' or 'excluded'.",
      ),
  })
  .superRefine((s, ctx) => {
    const hasBarangays = s.barangays !== undefined && s.barangays.length > 0;
    const requiresBarangays = s.kind === "included" || s.kind === "excluded";

    if (requiresBarangays && !hasBarangays) {
      ctx.addIssue({
        code: "custom",
        path: ["barangays"],
        message: `'${s.kind}' requires at least one barangay`,
      });
    }
    if (!requiresBarangays && s.barangays !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["barangays"],
        message: `'${s.kind}' must not specify barangays`,
      });
    }
  });

export type MunicipalityScopeWire = z.infer<typeof MunicipalityScopeWireSchema>;

export const MunicipalityAffectWireSchema = z.object({
  id: z.number().int().describe("beneco.municipalities.id"),
  name: z.string(),
  pcode: z
    .string()

    .optional()
    .describe("Philippine municipality code, if any"),
  confidence,
  scope: MunicipalityScopeWireSchema,
});

export type MunicipalityAffectWire = z.infer<
  typeof MunicipalityAffectWireSchema
>;

//
// AREA RESOLUTION
//

// Limits are checked after parsing, not as maxLength/maxItems: not every
// provider's strict mode accepts those keywords in the schema it is sent.
const MAX_TEXT = 200;
const MAX_ITEMS = 100;
const MAX_MUNICIPALITIES = 50;
const MAX_BARANGAYS = 500;

export const AreaResolutionWireSchema = z
  .object({
    municipalities: z
      .array(MunicipalityAffectWireSchema)

      .describe("Affected municipalities, each with its affected barangays."),
    unresolved: z
      .array(z.string())

      .describe(
        "Place-looking tokens that could not be mapped to any municipality/barangay.",
      ),
  })
  .superRefine((answer, ctx) => {
    const tooBig = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    const long = (value: string | undefined) =>
      value !== undefined && value.length > MAX_TEXT;
    if (answer.municipalities.length > MAX_MUNICIPALITIES)
      tooBig(`at most ${MAX_MUNICIPALITIES} municipalities`);
    if (answer.unresolved.length > MAX_ITEMS)
      tooBig(`at most ${MAX_ITEMS} unresolved names`);
    if (answer.unresolved.some(long))
      tooBig(`unresolved names must be at most ${MAX_TEXT} characters`);
    for (const m of answer.municipalities) {
      const barangays = m.scope.barangays ?? [];
      if (barangays.length > MAX_BARANGAYS)
        tooBig(`at most ${MAX_BARANGAYS} barangays per municipality`);
      const strings = [
        m.name,
        m.pcode,
        ...barangays.flatMap((b) => [b.name, b.mention, b.pcode]),
      ];
      if (strings.some(long))
        tooBig(`names and mentions must be at most ${MAX_TEXT} characters`);
      for (const b of barangays) {
        const areas = b.scope.areas ?? [];
        if (areas.length > MAX_ITEMS || areas.some(long))
          tooBig(
            `at most ${MAX_ITEMS} areas of at most ${MAX_TEXT} characters`,
          );
      }
    }
  });

export type AreaResolutionWire = z.infer<typeof AreaResolutionWireSchema>;
