import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const llmEnv = createEnv({
  server: {
    LLM_PROVIDER: z
      .enum(["gemini", "deepseek", "together", "openrouter"])
      .default("openrouter"),
    LLM_MODEL: z.string().optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_MAX_VALIDATION_RETRIES: z.coerce.number().default(2),
    LLM_MAX_OUTPUT_TOKENS: z.coerce.number().default(8192),
    /** Most notices sent to the AI per poll; the rest wait for the next poll. */
    LLM_MAX_PER_POLL: z.coerce.number().int().min(0).default(20),
    /** Most distinct cause wordings sorted into categories per poll; 0 turns it off. */
    LLM_MAX_CAUSES_PER_POLL: z.coerce.number().int().min(0).default(40),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
