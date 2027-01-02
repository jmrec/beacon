import { createFileRoute } from "@tanstack/react-router";

// One catch-all for /api/v1/*: a Hono app answers every request, including
// unknown addresses and methods. It loads on first use.
let app: { fetch(request: Request): Response | Promise<Response> } | undefined;

const handle = async ({ request }: { request: Request }) => {
  if (!app) {
    const { createApi } = await import("../../../server/open-data-app.ts");
    app = createApi();
  }
  return app.fetch(request);
};

export const Route = createFileRoute("/api/v1/$")({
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
