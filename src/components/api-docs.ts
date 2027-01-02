/** Turns the API's OpenAPI document into the data the /docs/api page shows. */

export const API_BASE_URL = "https://beacon.jmrecondo.com/api/v1";

interface SchemaObject {
  type?: string;
  enum?: string[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  example?: unknown;
  default?: unknown;
  "x-enumDescriptions"?: Record<string, string>;
  properties?: { error?: { properties?: { code?: { enum?: string[] } } } };
}

interface ParameterObject {
  name: string;
  required?: boolean;
  description?: string;
  schema?: SchemaObject;
}

interface ResponseObject {
  description?: string;
  content?: Record<string, { example?: unknown; schema?: SchemaObject }>;
}

interface OperationObject {
  summary?: string;
  description?: string;
  parameters?: ParameterObject[];
  responses?: Record<string, ResponseObject>;
}

export interface OpenApiDocument {
  paths: Record<string, Record<string, OperationObject>>;
}

export interface ParamDoc {
  name: string;
  required: boolean;
  values: string;
  defaultValue: string;
  description: string;
}

export interface ErrorDoc {
  status: number;
  code: string;
  description: string;
}

export interface EndpointDoc {
  id: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  params: ParamDoc[];
  exampleUrl: string;
  exampleResponse: string | null;
  errors: ErrorDoc[];
}

export interface ApiDocs {
  endpoints: EndpointDoc[];
  /** Errors every endpoint can return, listed once. */
  sharedErrors: ErrorDoc[];
}

export function allowedValues(schema: SchemaObject = {}): string {
  if (schema.enum) return schema.enum.join(", ");
  if (schema.pattern === "^\\d{4}-\\d{2}-\\d{2}$") return "Date, YYYY-MM-DD";
  if (schema.type === "integer") {
    return `Whole number, ${schema.minimum ?? 1} to ${schema.maximum}`;
  }
  if (schema.minLength || schema.maxLength) {
    return `Text, ${schema.minLength} to ${schema.maxLength} characters`;
  }
  return "Text";
}

// Use the schema's `default`; the prose ("Default 30d.") is the fallback.
const DEFAULT_SENTENCE = /(^|\. )Default:? ([^.]+)\.\s*/;
const DEFAULT_ANYWHERE = /\bdefault:? ([^.,]+)|(\w+) \(default\)/i;

export function defaultOf(description: string): string {
  const match = DEFAULT_ANYWHERE.exec(description);
  const value = match?.[1] ?? match?.[2];
  return value ? value.trim() : "None";
}

function paramDoc(p: ParameterObject): ParamDoc {
  const text = p.description ?? "";
  return {
    name: p.name,
    required: p.required === true,
    values: allowedValues(p.schema),
    defaultValue:
      p.schema?.default !== undefined
        ? String(p.schema.default)
        : defaultOf(text),
    // The default has its own column, so drop it from the prose. Lists of
    // values (statuses) follow the first paragraph and have their own table.
    description: text.replace(DEFAULT_SENTENCE, "$1").split("\n\n")[0].trim(),
  };
}

function exampleUrl(path: string, params: ParameterObject[]): string {
  const shown = [...params]
    .filter((p) => p.schema?.example !== undefined)
    .sort((a, b) => Number(b.required === true) - Number(a.required === true))
    .slice(0, 3);
  const query = new URLSearchParams(
    shown.map((p) => [p.name, String(p.schema?.example)]),
  ).toString();
  return `${API_BASE_URL}${path}${query ? `?${query}` : ""}`;
}

/** The "- CODE: meaning" lines of a response description, by code. */
function codeMeanings(description: string): Map<string, string> {
  const meanings = new Map<string, string>();
  for (const line of description.split("\n")) {
    const match = /^- ([A-Z_]+): (.*)$/.exec(line);
    if (match) meanings.set(match[1], match[2]);
  }
  return meanings;
}

function errorsOf(responses: Record<string, ResponseObject>): ErrorDoc[] {
  return Object.entries(responses)
    .filter(([status]) => Number(status) >= 400)
    .flatMap(([status, r]) => {
      const json = r.content?.["application/json"];
      const example = json?.example as
        | { error?: { code?: string } }
        | undefined;
      // A 400 lists every code it can return; show one row for each.
      const codes = json?.schema?.properties?.error?.properties?.code?.enum;
      if (codes?.length) {
        const meanings = codeMeanings(r.description ?? "");
        return codes.map((code) => ({
          status: Number(status),
          code,
          description: meanings.get(code) ?? "",
        }));
      }
      return [
        {
          status: Number(status),
          code: example?.error?.code ?? "",
          description: r.description ?? "",
        },
      ];
    });
}

const errorKey = (e: ErrorDoc) => `${e.status} ${e.code}`;

export function buildApiDocs(doc: OpenApiDocument): ApiDocs {
  const all = Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({
      id: `${method}-${path}`.replace(/[^a-z0-9]+/gi, "-").toLowerCase(),
      method: method.toUpperCase(),
      path,
      summary: op.summary ?? path,
      description: op.description ?? "",
      params: (op.parameters ?? []).map(paramDoc),
      exampleUrl: exampleUrl(path, op.parameters ?? []),
      exampleResponse: jsonExample(op.responses?.["200"]),
      errors: errorsOf(op.responses ?? {}),
    })),
  );
  const shared = all.length
    ? all[0].errors.filter((e) =>
        all.every((x) => x.errors.some((y) => errorKey(y) === errorKey(e))),
      )
    : [];
  const sharedKeys = new Set(shared.map(errorKey));
  return {
    sharedErrors: shared,
    endpoints: all.map((e) => ({
      ...e,
      errors: e.errors.filter((x) => !sharedKeys.has(errorKey(x))),
    })),
  };
}

function jsonExample(response?: ResponseObject): string | null {
  const example = response?.content?.["application/json"]?.example;
  return example === undefined ? null : JSON.stringify(example, null, 2);
}

/** What `state` means in the outage objects. Kept equal to the document's `x-enumDescriptions` by a test. */
export const STATUS_MEANINGS: { state: string; meaning: string }[] = [
  {
    state: "ongoing",
    meaning:
      "Happening now, as far as the latest advisory says. A planned outage is ongoing inside its time window.",
  },
  {
    state: "scheduled",
    meaning: "A planned outage that has not started yet.",
  },
  {
    state: "completed",
    meaning: "A planned outage whose end time has passed.",
  },
  {
    state: "cancelled",
    meaning: "A planned outage that the utility called off.",
  },
  {
    state: "restored",
    meaning: "An unplanned outage that the utility has marked as over.",
  },
  {
    state: "unconfirmed",
    meaning:
      "Beacon stopped getting updates before it could confirm how this outage ended. For an unplanned outage, no end time is given and downtime is counted only up to when updates stopped. For a planned one, the announced end time is kept.",
  },
];

export const MCP_URL = "https://beacon.jmrecondo.com/mcp";

/** What the docs page says about each tool in src/server/mcp/tools.ts. */
export const MCP_TOOLS = [
  {
    name: "find_place",
    does: "Finds a province, city or barangay by name, and which utilities serve it.",
  },
  {
    name: "current_outages",
    does: "Lists ongoing, unconfirmed and upcoming (next 14 days) outages for a place or a utility.",
  },
  {
    name: "outage_history",
    does: "Lists past outages. BENECO only, up to 90 days per request.",
  },
  {
    name: "uptime",
    does: "Shows how reliable the power was over 7, 30 or 90 days, based on recorded outages.",
  },
];
