import { createMCPServer } from "@tanstack/ai-mcp/server";
import { getOutageServices } from "../../outages/composition.ts";
import {
  isLimited,
  type Limiter,
  workerLimiter,
} from "../open-data/ratelimit.ts";
import { createTools, type McpServices } from "./tools.ts";

const MAX_BODY_CHARS = 16_000;

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  // No credentials are used, so any header the MCP client adds is fine.
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Expose-Headers": "Retry-After, mcp-protocol-version",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

const refuse = (
  status: number,
  message: string,
  headers: Record<string, string> = {},
) =>
  Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32000, message } },
    { status, headers: { ...HEADERS, ...headers } },
  );

export function createMcp(
  overrides: { services?: McpServices; limiter?: Limiter } = {},
) {
  const server = createMCPServer({
    name: "beacon",
    version: "1.0.0",
    tools: createTools(async () => overrides.services ?? getOutageServices()),
    onerror: (error) => console.error("mcp: request error", error),
  });

  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: { ...HEADERS, "Access-Control-Max-Age": "86400" },
        });
      }
      // Stateless: there is no stream to open (GET) or session to end (DELETE).
      if (request.method !== "POST") {
        return refuse(405, "use POST", { Allow: "POST, OPTIONS" });
      }
      const limiter =
        "limiter" in overrides
          ? overrides.limiter
          : await workerLimiter("MCP_LIMITER");
      if (await isLimited(limiter, request.headers.get("CF-Connecting-IP"))) {
        return refuse(429, "too many requests; retry after a minute", {
          "Retry-After": "60",
        });
      }
      // The declared size is refused before anything is read; the check after
      // reading covers requests that declare none.
      if (Number(request.headers.get("Content-Length")) > MAX_BODY_CHARS) {
        return refuse(413, "request too large");
      }
      try {
        const body = await request.text();
        if (body.length > MAX_BODY_CHARS) {
          return refuse(413, "request too large");
        }
        // A batch would run many tool calls in one request, past the Worker's
        // per-request limits.
        if (body.trimStart().startsWith("[")) {
          return refuse(400, "batch requests are not supported");
        }
        const response = await server.fetch(
          new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body,
          }),
        );
        const headers = new Headers(response.headers);
        for (const [name, value] of Object.entries(HEADERS)) {
          headers.set(name, value);
        }
        return new Response(response.body, {
          status: response.status,
          headers,
        });
      } catch (error) {
        console.error("mcp: request failed", error);
        return refuse(500, "Internal server error");
      }
    },
  };
}
