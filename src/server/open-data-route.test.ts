import { expect, it } from "vitest";
import { Route } from "../routes/api/v1/$.ts";

// The one TanStack route must hand every method to the API app.
it("serves /api/v1 through the catch-all route", async () => {
  const handlers = Route.options.server?.handlers as Record<
    string,
    (ctx: { request: Request }) => Promise<Response>
  >;
  const call = (path: string, method: string) =>
    handlers[method]({
      request: new Request(`http://localhost/api/v1${path}`, { method }),
    });
  expect((await call("/utilities", "GET")).status).toBe(200);
  expect((await call("/utilities", "OPTIONS")).status).toBe(204);
  expect((await call("/nothing", "GET")).status).toBe(404);
  expect((await call("/utilities", "POST")).status).toBe(405);
  expect(Object.keys(handlers).sort()).toEqual([
    "DELETE",
    "GET",
    "HEAD",
    "OPTIONS",
    "PATCH",
    "POST",
    "PUT",
  ]);
});
