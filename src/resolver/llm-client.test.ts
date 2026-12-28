import { afterEach, describe, expect, it, vi } from "vitest";

describe("getActiveLlm", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("defaults OpenRouter to Claude Haiku when LLM_MODEL is unset", async () => {
    vi.resetModules();
    vi.stubEnv("LLM_PROVIDER", "openrouter");
    vi.stubEnv("LLM_MODEL", "");

    const { getActiveLlm } = await import("./llm-client.ts");

    expect(getActiveLlm()).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-haiku-5.5",
    });
  });
});
