export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * True only when the limiter says no. A missing limiter (local dev, tests), a
 * missing key, or a limiter that throws all let the request through: an outage
 * of the limiter must never take the API down. The key is passed to
 * Cloudflare's counter and is not stored or logged here.
 */
export async function isLimited(
  limiter: Limiter | undefined,
  key: string | null,
): Promise<boolean> {
  if (!limiter || !key) return false;
  try {
    return !(await limiter.limit({ key })).success;
  } catch {
    return false;
  }
}

/** One of the Worker's rate limit bindings, or undefined where there is none. */
export async function workerLimiter(
  binding: "API_LIMITER" | "MCP_LIMITER" = "API_LIMITER",
): Promise<Limiter | undefined> {
  try {
    const { env } = await import("cloudflare:workers");
    return (env as unknown as Record<string, Limiter | undefined>)[binding];
  } catch {
    return undefined;
  }
}
