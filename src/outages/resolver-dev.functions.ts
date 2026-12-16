import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { llmEnv } from "../resolver/env.ts";
import { getActiveLlm } from "../resolver/llm-client.ts";
import { getResolverInspector } from "./composition.ts";

function assertDev() {
  if (!import.meta.env.DEV) throw notFound();
}

const periodInput = z.object({
  period: z.enum(["today", "this_week", "last_week"]),
});

const tryInput = z.object({
  text: z.string().trim().min(1).max(4000),
  feeder: z.string().trim().max(60).optional(),
  kind: z.enum(["unscheduled", "scheduled"]).optional(),
  ask: z.boolean().optional(),
  model: z
    .string()
    .trim()
    .regex(/^[\w.:/-]{0,120}$/)
    .optional(),
});

export const getResolverLlm = createServerFn({ method: "GET" }).handler(
  async () => {
    assertDev();
    return { enabled: !!llmEnv.LLM_API_KEY, ...getActiveLlm() };
  },
);

export const inspectResolver = createServerFn({ method: "GET" })
  .validator((data: z.input<typeof periodInput>) => periodInput.parse(data))
  .handler(async ({ data }) => {
    assertDev();
    return (await getResolverInspector()).inspect(data.period);
  });

export const tryResolver = createServerFn({ method: "POST" })
  .validator((data: z.input<typeof tryInput>) => tryInput.parse(data))
  .handler(async ({ data }) => {
    assertDev();
    return (await getResolverInspector()).try({
      ...data,
      model: data.model || undefined,
    });
  });
