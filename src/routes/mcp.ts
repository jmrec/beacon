import { createFileRoute } from "@tanstack/react-router";

// The MCP server answers every method on /mcp. It loads on first use.
let mcp: { fetch(request: Request): Promise<Response> } | undefined;

const handle = async ({ request }: { request: Request }) => {
  if (!mcp) {
    const { createMcp } = await import("../server/mcp/server.ts");
    mcp = createMcp();
  }
  return mcp.fetch(request);
};

export const Route = createFileRoute("/mcp")({
  server: {
    handlers: {
      GET: handle,
      HEAD: handle,
      OPTIONS: handle,
      POST: handle,
      PUT: handle,
      PATCH: handle,
      DELETE: handle,
    },
  },
});
