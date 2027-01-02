import type { z } from "@hono/zod-openapi";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { AreaSearchService } from "../outages/area-search.ts";
import { getOutageServices } from "../outages/composition.ts";
import type { OutageStore } from "../outages/store/types.ts";
import { DEFAULT_UTILITY_ID } from "../outages/utilities.ts";
import { getAnalyticsReport } from "./open-data/analytics.ts";
import { ApiError } from "./open-data/errors.ts";
import { getHistory, historyCsv } from "./open-data/history.ts";
import { searchPlaces } from "./open-data/places.ts";
import {
  isLimited,
  type Limiter,
  workerLimiter,
} from "./open-data/ratelimit.ts";
import {
  CACHE_CONTROL,
  envelopeResponse,
  errorResponse,
  handleOptionsRequest,
  handleOutagesRequest,
  handleUptimeRequest,
  handleUtilitiesRequest,
  jsonResponse,
  type OutageApiServices,
  pausedMeta,
  type UptimeApiService,
} from "./open-data-api.ts";
import {
  analyticsQuery,
  historyQuery,
  placesQuery,
} from "./open-data-schemas.ts";

export interface ApiServices extends Partial<OutageApiServices> {
  uptime?: UptimeApiService;
  store?: OutageStore;
  analytics?: Parameters<typeof getAnalyticsReport>[1]["analytics"];
  areaSearch?: AreaSearchService;
  /** Rate limiter; defaults to the Worker's API_LIMITER binding, if any. */
  limiter?: Limiter;
}

const RETRY_AFTER_SECONDS = "60";

function parse<T extends z.ZodType>(
  schema: T,
  query: Record<string, string | undefined>,
): z.output<T> {
  const result = schema.safeParse(query);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new ApiError(
    400,
    `INVALID_${String(issue.path[0] ?? "query").toUpperCase()}`,
    issue.message,
  );
}

export function createApi(overrides: ApiServices = {}) {
  // Real services load only when an endpoint needs one and the caller gave none.
  const services = async () => {
    const { limiter: _limiter, ...given } = overrides;
    return { ...(await getOutageServices()), ...given };
  };
  // strict: false so `/utilities/` answers like `/utilities`.
  const app = new OpenAPIHono({ strict: false });

  app.onError((error) => {
    if (error instanceof ApiError) {
      return errorResponse(error.status, error.code, error.message);
    }
    console.error("open-data-api: request failed", error);
    return errorResponse(500, "INTERNAL_ERROR", "Internal server error");
  });
  app.notFound(() =>
    errorResponse(
      404,
      "NOT_FOUND",
      "no such endpoint; see /api/v1/openapi.json",
    ),
  );

  // Every response gets the same cross-origin and sniffing headers, errors included.
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("Access-Control-Allow-Origin", "*");
    c.res.headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    c.res.headers.set("Access-Control-Expose-Headers", "Retry-After");
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    if (c.res.status >= 400) c.res.headers.set("Cache-Control", "no-store");
  });

  app.use("*", async (c, next) => {
    const method = c.req.method;
    if (method === "OPTIONS") return handleOptionsRequest();
    if (method !== "GET" && method !== "HEAD") {
      const response = errorResponse(
        405,
        "METHOD_NOT_ALLOWED",
        "this API is read-only: use GET",
      );
      response.headers.set("Allow", "GET, HEAD, OPTIONS");
      return response;
    }
    const limiter =
      "limiter" in overrides ? overrides.limiter : await workerLimiter();
    if (await isLimited(limiter, c.req.header("CF-Connecting-IP") ?? null)) {
      const response = errorResponse(
        429,
        "RATE_LIMITED",
        "too many requests; slow down and retry after the time in Retry-After",
      );
      response.headers.set("Retry-After", RETRY_AFTER_SECONDS);
      return response;
    }
    await next();
  });

  app.get("/api/v1/utilities", (c) => handleUtilitiesRequest(c.req.raw));
  app.get("/api/v1/outages", async (c) =>
    handleOutagesRequest(
      c.req.raw,
      overrides.feed && overrides.overlay
        ? ({
            feed: overrides.feed,
            overlay: overrides.overlay,
          } satisfies OutageApiServices)
        : undefined,
    ),
  );
  app.get("/api/v1/uptime", (c) =>
    handleUptimeRequest(
      c.req.raw,
      overrides.uptime ? { uptime: overrides.uptime } : undefined,
    ),
  );

  app.get("/api/v1/outages/history", async (c) => {
    const query = c.req.query();
    const csv = query.format === "csv";
    // A CSV is always the whole range, so paging input is not even validated.
    const { limit: _limit, cursor: _cursor, ...unpaged } = query;
    const q = parse(historyQuery, csv ? unpaged : query);
    const utilityId = q.utility ?? DEFAULT_UTILITY_ID;
    const page = await getHistory(
      { ...q, utilityId, limit: csv ? "all" : q.limit },
      { store: (await services()).store },
    );
    if (csv) {
      return new Response(historyCsv(page.outages), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="beacon-outages-${utilityId}-${page.range.from}_${page.range.to}.csv"`,
          "Cache-Control": CACHE_CONTROL,
        },
      });
    }
    return envelopeResponse(page, { utilityId, ...pausedMeta(utilityId) });
  });

  app.get("/api/v1/places", async (c) => {
    const q = parse(placesQuery, c.req.query());
    const places = await searchPlaces(q, await services());
    return envelopeResponse(places, { count: places.length });
  });

  app.get("/api/v1/analytics", async (c) => {
    const q = parse(analyticsQuery, c.req.query());
    const utilityId = q.utility ?? DEFAULT_UTILITY_ID;
    const window = q.window ?? "30d";
    const report = await getAnalyticsReport(
      { utilityId, window },
      await services(),
    );
    return envelopeResponse(report, {
      utilityId,
      window,
      ...pausedMeta(utilityId),
    });
  });

  let document: string | undefined;
  app.get("/api/v1/openapi.json", async () => {
    if (!document) {
      const { API_DESCRIPTION, registerDocs } = await import(
        "./open-data-openapi.ts"
      );
      registerDocs(app.openAPIRegistry);
      document = JSON.stringify(
        app.getOpenAPI31Document({
          openapi: "3.1.0",
          info: {
            title: "Beacon Open Data API",
            version: "1.0.0",
            description: API_DESCRIPTION,
          },
          servers: [{ url: "/api/v1" }],
        }),
      );
    }
    return jsonResponse(JSON.parse(document), {
      cacheControl: "public, max-age=3600, s-maxage=86400",
    });
  });

  return app;
}
