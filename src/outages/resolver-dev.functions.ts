import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequestUrl } from "@tanstack/react-start/server";
import { z } from "zod";
import { llmEnv } from "../resolver/env.ts";
import {
  type GoldenRecord,
  GoldenResolutionSchema,
  goldenProblems,
  toAreaResolution,
} from "../resolver/golden.ts";
import { getActiveLlm } from "../resolver/llm-client.ts";
import { resolutionKey } from "../resolver/resolution-key.ts";
import { getResolverInspector } from "./composition.ts";

const DEV_RESOLVER_MIDDLEWARE = "/__beacon/dev/resolver";

function assertDev() {
  if (!import.meta.env.DEV) throw notFound();
}

async function devMiddlewareJson<T>(path: string, init?: RequestInit) {
  const url = new URL(`${DEV_RESOLVER_MIDDLEWARE}${path}`, getRequestUrl());
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(`Dev resolver middleware failed (${response.status})`);
  }
  return (await response.json()) as T;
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

const goldenInput = z.object({
  text: z.string().trim().min(1).max(4000),
  feeder: z.string().trim().max(60).optional(),
  kind: z.enum(["unscheduled", "scheduled"]),
  outageId: z.number().int().optional(),
  expected: GoldenResolutionSchema,
  edited: z.boolean(),
  note: z.string().trim().max(2000).optional(),
});

const keyInput = z.object({ key: z.string().regex(/^[0-9a-f]{64}$/) });

/** Golden records by area key. */
export const getGoldenRecords = createServerFn({ method: "GET" }).handler(
  async (): Promise<Record<string, GoldenRecord>> => {
    assertDev();
    return devMiddlewareJson<Record<string, GoldenRecord>>("/golden");
  },
);

export const getResolverGazetteer = createServerFn({ method: "GET" }).handler(
  async () => {
    assertDev();
    return (await getResolverInspector()).gazetteer();
  },
);

export const saveGoldenRecord = createServerFn({ method: "POST" })
  .validator((data: z.input<typeof goldenInput>) => goldenInput.parse(data))
  .handler(async ({ data }) => {
    assertDev();
    const expected = toAreaResolution(data.expected);
    const problems = goldenProblems(
      expected,
      await (await getResolverInspector()).gazetteer(),
    );
    if (problems.length > 0) throw new Error(problems.join("; "));
    const record: GoldenRecord = {
      version: 1,
      key: resolutionKey(data.text, data.feeder),
      kind: data.kind,
      outageId: data.outageId,
      feeder: data.feeder || undefined,
      text: data.text,
      expected,
      edited: data.edited,
      note: data.note || undefined,
      savedAt: new Date().toISOString(),
    };
    return devMiddlewareJson<GoldenRecord>("/golden", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
  });

export const deleteGoldenRecord = createServerFn({ method: "POST" })
  .validator((data: z.input<typeof keyInput>) => keyInput.parse(data))
  .handler(async ({ data }) => {
    assertDev();
    await devMiddlewareJson<{ ok: boolean }>(
      `/golden?key=${encodeURIComponent(data.key)}`,
      { method: "DELETE" },
    );
    return { ok: true };
  });
