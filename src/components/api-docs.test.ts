import { describe, expect, it } from "vitest";
import { createTools } from "#/server/mcp/tools.ts";
import { createApi } from "#/server/open-data-app.ts";
import {
  API_BASE_URL,
  allowedValues,
  buildApiDocs,
  defaultOf,
  MCP_TOOLS,
  type OpenApiDocument,
  STATUS_MEANINGS,
} from "./api-docs.ts";

async function realDocument() {
  const response = await createApi({ limiter: undefined }).fetch(
    new Request("http://localhost/api/v1/openapi.json"),
  );
  return (await response.json()) as OpenApiDocument & {
    paths: Record<string, Record<string, { parameters?: { name: string }[] }>>;
  };
}

describe("API docs page data", () => {
  it("has a section for every endpoint in the OpenAPI document", async () => {
    const doc = await realDocument();
    const expected = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((m) => `${m.toUpperCase()} ${path}`),
    );
    const shown = buildApiDocs(doc).endpoints.map(
      (e) => `${e.method} ${e.path}`,
    );
    expect(expected.length).toBeGreaterThanOrEqual(6);
    expect(shown.sort()).toEqual(expected.sort());
  });

  it("has a row for every parameter of every endpoint", async () => {
    const doc = await realDocument();
    for (const e of buildApiDocs(doc).endpoints) {
      const names = (doc.paths[e.path].get.parameters ?? []).map((p) => p.name);
      expect(e.params.map((p) => p.name)).toEqual(names);
    }
  });

  it("explains each status exactly as the document does", async () => {
    const doc = (await realDocument()) as unknown as {
      paths: Record<
        string,
        {
          get: {
            parameters: {
              name: string;
              schema: {
                enum?: string[];
                "x-enumDescriptions"?: Record<string, string>;
              };
            }[];
          };
        }
      >;
    };
    const state = doc.paths["/outages/history"].get.parameters.find(
      (p) => p.name === "state",
    );
    const fromDocument = state?.schema["x-enumDescriptions"] ?? {};
    expect(STATUS_MEANINGS.map((s) => s.state)).toEqual(state?.schema.enum);
    for (const { state: value, meaning } of STATUS_MEANINGS) {
      expect(fromDocument[value]).toBe(meaning);
    }
  });

  it("shows one error row for each code a 400 can return", async () => {
    const docs = buildApiDocs(await realDocument());
    const history = docs.endpoints.find((e) => e.path === "/outages/history");
    const codes = (history?.errors ?? [])
      .filter((e) => e.status === 400)
      .map((e) => e.code);
    expect(codes).toEqual(
      expect.arrayContaining(["INVALID_FROM", "INVALID_TO", "INVALID_KIND"]),
    );
    expect(
      history?.errors.find((e) => e.code === "INVALID_KIND")?.description,
    ).toBe("kind is not scheduled or unscheduled.");
  });

  it("reads defaults from the schema, and keeps the prose for the text", async () => {
    const docs = buildApiDocs(await realDocument());
    const history = docs.endpoints.find((e) => e.path === "/outages/history");
    expect(history?.params.find((p) => p.name === "limit")?.defaultValue).toBe(
      "50",
    );
    expect(
      history?.params.find((p) => p.name === "state")?.description,
    ).not.toContain("- ongoing");
  });

  it("lists errors shared by all endpoints once", async () => {
    const docs = buildApiDocs(await realDocument());
    expect(docs.sharedErrors.map((e) => e.status)).toContain(500);
    for (const e of docs.endpoints) {
      expect(e.errors.some((x) => x.status === 500)).toBe(false);
    }
  });
});

describe("AI assistant section", () => {
  it("lists exactly the tools the MCP server registers", () => {
    const registered = createTools(async () => {
      throw new Error("listing tools needs no services");
    }).map((t) => t.name);
    expect(MCP_TOOLS.map((t) => t.name).sort()).toEqual(registered.sort());
  });
});

describe("parameter text", () => {
  it("reads defaults from the description prose", () => {
    expect(defaultOf("Utility id. Default beneco.")).toBe("beneco");
    expect(defaultOf("Outages per page, default 50, max 200.")).toBe("50");
    expect(defaultOf("json (default) or csv: one row.")).toBe("json");
    expect(defaultOf("Only this kind.")).toBe("None");
  });

  it("describes allowed values", () => {
    expect(allowedValues({ enum: ["7d", "30d"] })).toBe("7d, 30d");
    expect(allowedValues({ type: "integer", minimum: 1, maximum: 20 })).toBe(
      "Whole number, 1 to 20",
    );
    expect(allowedValues({ type: "string" })).toBe("Text");
  });

  it("builds a copyable example URL from required parameters first", () => {
    const docs = buildApiDocs({
      paths: {
        "/places": {
          get: {
            parameters: [
              { name: "limit", schema: { example: 5 } },
              { name: "q", required: true, schema: { example: "asin" } },
            ],
          },
        },
      },
    });
    expect(docs.endpoints[0].exampleUrl).toBe(
      `${API_BASE_URL}/places?q=asin&limit=5`,
    );
  });
});
