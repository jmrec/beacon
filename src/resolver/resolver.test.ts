import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Gazetteer } from "../outages/areas/matcher.ts";
import type { AreaTask } from "./area-types.ts";

const chat = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/ai", () => ({ chat }));
vi.mock("./env.ts", () => ({
  llmEnv: { LLM_MAX_VALIDATION_RETRIES: 2 },
}));
vi.mock("./llm-client.ts", () => ({
  createLlmAdapter: () => ({}),
  createLlmModelOptions: () => ({}),
  getActiveLlm: () => ({ provider: "test", model: "test" }),
}));

const { resolveArea } = await import("./resolver.ts");

const gazetteer: Gazetteer = {
  municipalities: [
    {
      id: 1401102,
      name: "Baguio City",
      pcode: "PH1401102",
      barangays: [
        { id: 14, name: "Asin Road", pcode: "PH1401102002", feeders: ["F3"] },
      ],
    },
  ],
  aliases: {},
};

const task: AreaTask = {
  key: "u-1",
  kind: "unscheduled",
  outageId: 1,
  text: "Baguio City: Asin Road",
  feeder: "F3",
};

const answer = (id: number, mention: string) => ({
  municipalities: [
    {
      id: 1401102,
      name: "Baguio City",
      confidence: "high",
      scope: {
        kind: "included",
        barangays: [
          {
            id,
            name: "Asin Road",
            mention,
            confidence: "high",
            scope: { kind: "whole" },
          },
        ],
      },
    },
  ],
  unresolved: [],
});

const prompts = () =>
  chat.mock.calls.map(([options]) => options.messages[0].content as string);

describe("resolveArea", () => {
  beforeEach(() => chat.mockReset());

  it("resends with the failed checks and keeps the corrected answer", async () => {
    chat
      .mockResolvedValueOnce(answer(777, "Asin Road"))
      .mockResolvedValueOnce(answer(14, "Asin Road"));

    const { resolution, metrics } = await resolveArea(task, gazetteer);

    expect(metrics.attempts).toBe(2);
    expect(prompts()[1]).toContain("Asin Road: is not in the gazetteer");
    expect(resolution.unresolved).toEqual([]);
    expect(resolution.municipalities[0].scope).toMatchObject({
      barangays: [{ id: 14 }],
    });
  });

  it("gives up as unresolved once the retries run out", async () => {
    chat.mockResolvedValue(answer(14, "Session Road"));

    const { resolution, metrics } = await resolveArea(task, gazetteer);

    // One try plus two retries.
    expect(metrics.attempts).toBe(3);
    expect(resolution.municipalities).toEqual([]);
    expect(resolution.unresolved).toEqual(["Asin Road"]);
  });

  it("counts schema failures and check failures against one budget", async () => {
    chat
      .mockRejectedValueOnce(
        new Error("structured-output-validation-failed: bad shape"),
      )
      .mockResolvedValueOnce(answer(777, "Asin Road"))
      .mockResolvedValueOnce(answer(777, "Asin Road"))
      .mockResolvedValueOnce(answer(14, "Asin Road"));

    const { resolution, metrics } = await resolveArea(task, gazetteer);

    expect(metrics.attempts).toBe(3);
    expect(chat).toHaveBeenCalledTimes(3);
    expect(resolution.unresolved).toEqual(["Asin Road"]);
  });

  it("caps the notice text and neutralises triple quotes in the prompt", async () => {
    chat.mockResolvedValue(answer(14, "Asin Road"));

    await resolveArea(
      { ...task, text: `a"""b${"x".repeat(100_000)}` },
      gazetteer,
    );

    const prompt = prompts()[0];
    expect(prompt.length).toBeLessThan(10_000);
    // Only the two delimiters remain.
    expect(prompt.split('"""')).toHaveLength(3);
    expect(prompt).toContain("a'''b");
  });
});
