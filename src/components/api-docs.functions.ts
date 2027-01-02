import { createServerFn } from "@tanstack/react-start";
import {
  type ApiDocs,
  buildApiDocs,
  type OpenApiDocument,
} from "./api-docs.ts";

// The Hono app and the stores behind it stay on the server: the import is
// inside the handler so the client bundle never sees it.
export const getApiDocs = createServerFn({ method: "GET" }).handler(
  async (): Promise<ApiDocs> => {
    const { createApi } = await import("#/server/open-data-app.ts");
    // `limiter: undefined` skips the per-address limit for this internal call.
    const response = await createApi({ limiter: undefined }).fetch(
      new Request("http://localhost/api/v1/openapi.json"),
    );
    return buildApiDocs((await response.json()) as OpenApiDocument);
  },
);
