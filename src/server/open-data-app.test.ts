import { describe, expect, it, vi } from "vitest";
import type { Advisory } from "../outages/advisory/types.ts";
import { InMemoryOutageStore } from "../outages/store/memory-store.ts";
import { createApi } from "./open-data-app.ts";

vi.mock("../outages/geo-bundle.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../outages/geo-bundle.ts")>()),
  isFullGeoBundleLoaded: () => false,
  loadUtilityGeoSlice: async () => null,
}));

const store = new InMemoryOutageStore();
const advisory: Advisory = {
  id: 1,
  utilityId: "beneco",
  kind: "unscheduled",
  state: "restored",
  feederRaw: "F3",
  feeder: "FEEDER_03",
  area: "Somewhere",
  reason: "Repair",
  consumers: null,
  startsAt: new Date(Date.now() - 3_600_000),
  endsAt: new Date(Date.now() - 1_800_000),
  timesConsistent: true,
};
await store.upsertAdvisories([advisory]);

const areaSearch = {
  search: vi.fn(async (_q: string) => [
    {
      level: "barangay" as const,
      pcode: "1430300002",
      labels: {
        primary: "Asin",
        secondary: "Baguio City",
        tertiary: "Benguet",
      },
      utilityIds: ["beneco"],
    },
  ]),
};

const get = (
  path: string,
  options: { limiter?: unknown; headers?: Record<string, string> } = {},
) => {
  const app = createApi({
    store,
    areaSearch,
    analytics: {
      getAnalytics: vi.fn(async () => ({
        window: "30d",
        points: [],
        totals: {},
      })) as never,
    },
    limiter: options.limiter as never,
  });
  return app.fetch(
    new Request(`http://localhost/api/v1${path}`, { headers: options.headers }),
  );
};

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Type")).toBe(
    "application/json; charset=utf-8",
  );
  const body = await response.json();
  expect(Object.keys(body)).toEqual(["error"]);
  expect(body.error.code).toBe(code);
}

describe("trailing slashes", () => {
  it.each([
    "/utilities/",
    "/outages/?utility=beneco",
    "/uptime/",
    "/outages/history/",
    "/places/?q=asin",
    "/analytics/",
    "/openapi.json/",
  ])("answers %s", async (path) => {
    const app = createApi({
      store,
      areaSearch,
      limiter: undefined,
      feed: {
        getFeed: async () => ({ unscheduled: [], scheduled: [] }),
      },
      overlay: { getOverlay: async () => [] },
      uptime: {
        getUptime: async () => ({ planned: [], unmapped: [] }),
        listBarangays: async () => [],
      } as never,
      analytics: { getAnalytics: async () => ({}) } as never,
    });
    const response = await app.fetch(
      new Request(`http://localhost/api/v1${path}`),
    );
    expect(response.status).toBe(200);
  });
});

describe("unknown addresses and methods", () => {
  it("answers a JSON 404", async () => {
    await expectError(await get("/nothing"), 404, "NOT_FOUND");
  });

  it("answers a JSON 405 to writes, and 204 to OPTIONS anywhere", async () => {
    const app = createApi({});
    const post = await app.fetch(
      new Request("http://localhost/api/v1/outages", { method: "POST" }),
    );
    await expectError(post, 405, "METHOD_NOT_ALLOWED");
    expect(post.headers.get("Allow")).toBe("GET, HEAD, OPTIONS");
    const options = await app.fetch(
      new Request("http://localhost/api/v1/whatever", { method: "OPTIONS" }),
    );
    expect(options.status).toBe(204);
  });
});

describe("GET /outages/history", () => {
  it("returns the envelope with cache headers", async () => {
    const response = await get("/outages/history");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("max-age=60");
    const body = await response.json();
    expect(body.meta).toMatchObject({ version: "v1", utilityId: "beneco" });
    expect(body.data.outages).toHaveLength(1);
    expect(body.data.outages[0]).toMatchObject({
      id: 1,
      placedBy: expect.any(String),
    });
    expect(body.data.outages[0].unresolved).toEqual(expect.any(Array));
  });

  it("keeps the error body shape for bad input instead of Hono's default", async () => {
    await expectError(
      await get("/outages/history?limit=999"),
      400,
      "INVALID_LIMIT",
    );
    await expectError(
      await get("/outages/history?limit=abc"),
      400,
      "INVALID_LIMIT",
    );
    await expectError(
      await get("/outages/history?kind=x"),
      400,
      "INVALID_KIND",
    );
    await expectError(
      await get("/outages/history?state=x"),
      400,
      "INVALID_STATE",
    );
    await expectError(
      await get("/outages/history?format=xml"),
      400,
      "INVALID_FORMAT",
    );
    await expectError(
      await get("/outages/history?from=yesterday"),
      400,
      "INVALID_FROM",
    );
    await expectError(
      await get("/outages/history?from=2026-12-10&to=2026-12-01"),
      400,
      "INVALID_RANGE",
    );
    await expectError(
      await get("/outages/history?from=2026-01-01&to=2026-12-01"),
      400,
      "RANGE_TOO_LARGE",
    );
    await expectError(
      await get("/outages/history?pcode=12"),
      400,
      "INVALID_PCODE",
    );
    await expectError(
      await get("/outages/history?cursor=zz"),
      400,
      "INVALID_CURSOR",
    );
    await expectError(
      await get("/outages/history?utility=nope"),
      400,
      "INVALID_UTILITY",
    );
  });

  it("refuses utilities without permission, with CORS and no caching", async () => {
    await expectError(
      await get("/outages/history?utility=aleco"),
      403,
      "HISTORY_NOT_AVAILABLE",
    );
    await expectError(
      await get("/outages/history?utility=aleco&format=csv"),
      403,
      "HISTORY_NOT_AVAILABLE",
    );
    await expectError(
      await get("/analytics?utility=aleco"),
      403,
      "HISTORY_NOT_AVAILABLE",
    );
  });

  it("ignores cursor and limit for CSV, even invalid ones", async () => {
    // A cursor older than every outage: JSON would return nothing after it.
    const past = btoa("1.unscheduled.1");
    for (const paging of [`cursor=${past}`, "cursor=zz", "limit=999&cursor="]) {
      const response = await get(`/outages/history?format=csv&${paging}`);
      expect(response.status, paging).toBe(200);
      const lines = (await response.text()).trimEnd().split("\r\n");
      expect(lines, paging).toHaveLength(2);
    }
  });

  it("says why history is closed without claiming anyone agreed", async () => {
    const message =
      "Beacon shares outage history, CSV and analytics only for BENECO for now. Recent outages (/outages) and uptime (/uptime) are still available for ALECO.";
    const response = await get("/outages/history?utility=aleco");
    expect((await response.json()).error.message).toBe(message);
    const doc = JSON.stringify(await (await get("/openapi.json")).json());
    expect(doc).toContain(message);
    expect(doc).not.toMatch(/agreed/);
  });

  it("serves CSV as an attachment", async () => {
    const response = await get("/outages/history?format=csv&limit=1");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/csv; charset=utf-8",
    );
    expect(response.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="beacon-outages-beneco-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const text = await response.text();
    expect(text.split("\r\n")[0]).toContain("utilityId,id,kind");
  });
});

describe("GET /places and /analytics", () => {
  it("finds places", async () => {
    const body = await (await get("/places?q=asin&limit=5")).json();
    expect(body.meta.count).toBe(1);
    expect(body.data[0]).toEqual({
      pcode: "1430300002",
      level: "barangay",
      name: "Asin",
      within: ["Baguio City", "Benguet"],
      utilityIds: ["beneco"],
    });
    expect(areaSearch.search).toHaveBeenCalledWith("asin", 5);
  });

  it("validates places input", async () => {
    await expectError(await get("/places"), 400, "INVALID_Q");
    await expectError(await get("/places?q=a"), 400, "INVALID_Q");
    await expectError(
      await get("/places?q=asin&limit=21"),
      400,
      "INVALID_LIMIT",
    );
  });

  it("returns analytics and validates the window", async () => {
    const body = await (await get("/analytics?window=7d")).json();
    expect(body.meta).toMatchObject({ utilityId: "beneco", window: "7d" });
    await expectError(await get("/analytics?window=1y"), 400, "INVALID_WINDOW");
  });
});

describe("rate limit", () => {
  const ip = { "CF-Connecting-IP": "203.0.113.9" };

  it("lets requests through while under the limit", async () => {
    const limiter = { limit: vi.fn(async () => ({ success: true })) };
    expect((await get("/utilities", { limiter, headers: ip })).status).toBe(
      200,
    );
    expect(limiter.limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
  });

  it("answers 429 with Retry-After, CORS and no-store", async () => {
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const response = await get("/utilities", { limiter, headers: ip });
    await expectError(response, 429, "RATE_LIMITED");
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(response.headers.get("Access-Control-Expose-Headers")).toBe(
      "Retry-After",
    );
  });

  it("does not limit OPTIONS", async () => {
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const app = createApi({ limiter });
    const response = await app.fetch(
      new Request("http://localhost/api/v1/utilities", {
        method: "OPTIONS",
        headers: ip,
      }),
    );
    expect(response.status).toBe(204);
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it("lets requests through with no limiter, a failing one, or no address", async () => {
    expect((await get("/utilities", { headers: ip })).status).toBe(200);
    const broken = {
      limit: vi.fn(async () => {
        throw new Error("down");
      }),
    };
    expect(
      (await get("/utilities", { limiter: broken, headers: ip })).status,
    ).toBe(200);
    const strict = { limit: vi.fn(async () => ({ success: false })) };
    expect((await get("/utilities", { limiter: strict })).status).toBe(200);
    expect(strict.limit).not.toHaveBeenCalled();
  });

  it("does not put the address in a response or a log line", async () => {
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "warn"),
    ];
    const limiter = { limit: vi.fn(async () => ({ success: false })) };
    const response = await get("/utilities", { limiter, headers: ip });
    expect(await response.text()).not.toContain("203.0.113.9");
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(
      "203.0.113.9",
    );
    for (const log of logs) log.mockRestore();
  });
});

type Media = { schema?: unknown; example?: unknown };
type OperationItem = {
  get: {
    summary?: string;
    description?: string;
    parameters?: { name: string; description?: string }[];
    responses: Record<string, { content: Record<string, Media> }>;
  };
};

describe("GET /openapi.json", () => {
  it("documents every endpoint with schemas, descriptions and examples", async () => {
    const response = await get("/openapi.json");
    expect(response.status).toBe(200);
    const doc = await response.json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).sort()).toEqual([
      "/analytics",
      "/outages",
      "/outages/history",
      "/places",
      "/uptime",
      "/utilities",
    ]);
    expect(doc.info.description).toMatch(
      /no result does not mean the power was on/,
    );
    for (const [path, item] of Object.entries<OperationItem>(doc.paths)) {
      const op = item.get;
      expect(op.summary, path).toBeTruthy();
      expect(op.description, path).toBeTruthy();
      const ok = op.responses["200"].content;
      for (const media of Object.values<Media>(ok)) {
        expect(media.schema, path).toBeDefined();
        expect(media.example, path).toBeDefined();
      }
      expect(
        op.responses["500"].content["application/json"].schema,
        path,
      ).toBeDefined();
      for (const param of op.parameters ?? []) {
        expect(param.description, `${path} ${param.name}`).toBeTruthy();
      }
    }
    expect(
      doc.paths["/outages/history"].get.responses["200"].content["text/csv"],
    ).toBeDefined();
    expect(doc.paths["/outages/history"].get.responses["403"]).toBeDefined();
  });

  type Param = {
    name: string;
    description?: string;
    schema: {
      enum?: string[];
      default?: unknown;
      "x-enumDescriptions"?: Record<string, string>;
    };
  };
  type Doc = {
    paths: Record<
      string,
      {
        get: {
          parameters?: Param[];
          responses: Record<
            string,
            {
              description: string;
              content?: Record<
                string,
                {
                  example?: { error?: { code: string; message: string } };
                  schema?: {
                    properties?: {
                      error?: { properties?: { code?: { enum?: string[] } } };
                    };
                  };
                }
              >;
            }
          >;
        };
      }
    >;
  };
  const document = async () =>
    (await (await get("/openapi.json")).json()) as Doc;

  it("puts real defaults in the parameter schemas", async () => {
    const doc = await document();
    const defaults = (path: string) =>
      Object.fromEntries(
        (doc.paths[path].get.parameters ?? [])
          .filter((p) => p.schema.default !== undefined)
          .map((p) => [p.name, p.schema.default]),
      );
    expect(defaults("/outages")).toEqual({
      utility: "beneco",
      period: "today",
    });
    expect(defaults("/uptime")).toEqual({ utility: "beneco", window: "30d" });
    expect(defaults("/outages/history")).toEqual({
      utility: "beneco",
      limit: 50,
      format: "json",
    });
    expect(defaults("/places")).toEqual({ limit: 10 });
    expect(defaults("/analytics")).toEqual({
      utility: "beneco",
      window: "30d",
    });
    // The prose stays too.
    const history = doc.paths["/outages/history"].get.parameters ?? [];
    expect(history.find((p) => p.name === "limit")?.description).toMatch(
      /default 50/,
    );
  });

  it("gives /outages and /outages/history the same statuses, each explained", async () => {
    const doc = await document();
    const state = (doc.paths["/outages/history"].get.parameters ?? []).find(
      (p) => p.name === "state",
    );
    expect(state?.schema.enum).toEqual([
      "ongoing",
      "scheduled",
      "completed",
      "cancelled",
      "restored",
      "unconfirmed",
    ]);
    const meanings = state?.schema["x-enumDescriptions"] ?? {};
    expect(Object.keys(meanings).sort()).toEqual(
      [...(state?.schema.enum ?? [])].sort(),
    );
    expect(meanings.unconfirmed).toBe(
      "Beacon stopped getting updates before it could confirm how this outage ended. For an unplanned outage, no end time is given and downtime is counted only up to when updates stopped. For a planned one, the announced end time is kept.",
    );
    for (const value of state?.schema.enum ?? []) {
      expect(state?.description).toContain(`- ${value}: `);
    }
    const text = JSON.stringify(doc);
    expect(text).not.toContain('withdrawn"');
  });

  it("says history is chosen by start date and lists twins once", async () => {
    const history = (await document()).paths["/outages/history"].get as {
      description?: string;
      parameters?: Param[];
    };
    for (const name of ["from", "to"]) {
      expect(
        history.parameters?.find((p) => p.name === name)?.description,
      ).toMatch(/start date/);
    }
    expect(history.description).toMatch(/by their start date/);
    expect(history.description).toMatch(/listed once, as the planned outage/);
  });

  it("documents a 429 and the real 500 message on every endpoint", async () => {
    const doc = await document();
    for (const [path, item] of Object.entries(doc.paths)) {
      expect(item.get.responses["429"], path).toBeDefined();
      expect(
        item.get.responses["500"].content?.["application/json"].example?.error
          ?.message,
        path,
      ).toBe("Internal server error");
    }
  });

  it("lists every error code a 400 can return", async () => {
    const doc = await document();
    const codesOf = (path: string) =>
      doc.paths[path].get.responses["400"].content?.["application/json"].schema
        ?.properties?.error?.properties?.code?.enum ?? [];
    const cases: [string, string][] = [
      ["/outages/history", "/outages/history?utility=nope"],
      ["/outages/history", "/outages/history?from=x"],
      ["/outages/history", "/outages/history?to=x"],
      ["/outages/history", "/outages/history?from=2026-02-30"],
      ["/outages/history", "/outages/history?from=2026-12-10&to=2026-12-01"],
      ["/outages/history", "/outages/history?from=2026-01-01&to=2026-12-01"],
      ["/outages/history", "/outages/history?kind=x"],
      ["/outages/history", "/outages/history?state=withdrawn"],
      ["/outages/history", "/outages/history?pcode=1"],
      ["/outages/history", "/outages/history?limit=0"],
      ["/outages/history", "/outages/history?cursor=zz"],
      ["/outages/history", "/outages/history?format=x"],
      ["/places", "/places"],
      ["/places", "/places?q=%20%20a"],
      ["/places", "/places?q=ab&limit=99"],
      ["/analytics", "/analytics?window=1y"],
      ["/analytics", "/analytics?utility=nope"],
      ["/outages", "/outages?period=x"],
      ["/outages", "/outages?utility=nope"],
      ["/uptime", "/uptime?window=1y"],
      ["/uptime", "/uptime?pcode=x"],
      ["/uptime", "/uptime?utility=nope"],
    ];
    for (const [path, url] of cases) {
      const response = await get(url);
      expect(response.status, url).toBe(400);
      const { error } = await response.json();
      expect(codesOf(path), url).toContain(error.code);
    }
    // And the list has nothing the endpoint cannot return.
    const returned = new Set<string>();
    for (const [path, url] of cases) {
      if (path === "/outages/history") {
        returned.add((await (await get(url)).json()).error.code);
      }
    }
    expect([...returned].sort()).toEqual(codesOf("/outages/history").sort());
  });
});
