import type { AreaOverlayOutage } from "../components/area-overlay.ts";
import { isPsgc, normalizeLegacyPcode } from "../lib/psgc.ts";
import { getOutageServices } from "../outages/composition.ts";
import {
  getPsgcGazetteer,
  isFullGeoBundleLoaded,
  loadUtilityGeoSlice,
} from "../outages/geo-bundle.ts";
import { periodRange } from "../outages/periods.ts";
import type { Outage, OutageFeed, OutagePeriod } from "../outages/types.ts";
import type {
  BarangayNotice,
  BarangayPlanned,
  BarangayUptime,
  PlannedAdvisory,
  UnmappedAdvisory,
  UptimeBarangay,
  UptimeReport,
  UptimeWindow,
} from "../outages/uptime.ts";
import {
  DEFAULT_UTILITY_ID,
  listActiveUtilities,
  type UtilityConfig,
  updatesPausedSince,
} from "../outages/utilities.ts";
import { historyAllowedFor as historyAvailableFor } from "./open-data/access.ts";

const API_VERSION = "v1";
const PSGC_VERSION = "Q2_2024";
const ATTRIBUTION =
  "Beacon Open Data (unofficial; sourced from utility advisories)";

export const CACHE_CONTROL =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
export const UTILITIES_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const OUTAGE_PERIODS: readonly OutagePeriod[] = [
  "today",
  "this_week",
  "last_week",
];
const UPTIME_WINDOWS: readonly UptimeWindow[] = ["7d", "30d", "90d"];

export interface OutageApiServices {
  feed: {
    getFeed(period: OutagePeriod, utilityId?: string): Promise<OutageFeed>;
  };
  overlay: {
    getOverlay(
      period: OutagePeriod,
      utilityId?: string,
    ): Promise<AreaOverlayOutage[]>;
  };
}

export interface UptimeApiService {
  getUptime(window: UptimeWindow, utilityId?: string): Promise<UptimeReport>;
  getBarangayUptime(
    window: UptimeWindow,
    pcode: string,
    utilityId?: string,
  ): Promise<BarangayUptime | null>;
  listBarangays(utilityId?: string): Promise<UptimeBarangay[]>;
}

export interface UptimeApiServices {
  uptime: UptimeApiService;
}

export function jsonResponse(
  body: unknown,
  options: { cacheControl?: string; status?: number } = {},
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    ...CORS_HEADERS,
  };
  if (options.cacheControl) {
    headers["Cache-Control"] = options.cacheControl;
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  });
}

export function envelopeResponse<T>(
  data: T,
  endpointMeta: Record<string, unknown> = {},
  cacheControl = CACHE_CONTROL,
): Response {
  return jsonResponse(
    {
      meta: {
        version: API_VERSION,
        generatedAt: new Date().toISOString(),
        psgcVersion: PSGC_VERSION,
        attribution: ATTRIBUTION,
        ...endpointMeta,
      },
      data,
    },
    { cacheControl },
  );
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
): Response {
  return jsonResponse(
    { error: { code, message } },
    { status, cacheControl: "no-store" },
  );
}

export function optionsResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...CORS_HEADERS,
      "Access-Control-Max-Age": "86400",
    },
  });
}

export function handleOptionsRequest(): Response {
  return optionsResponse();
}

function isActiveUtility(id: string): boolean {
  return listActiveUtilities().some((utility) => utility.id === id);
}

function isOutagePeriod(value: string): value is OutagePeriod {
  return (OUTAGE_PERIODS as readonly string[]).includes(value);
}

function isUptimeWindow(value: string): value is UptimeWindow {
  return (UPTIME_WINDOWS as readonly string[]).includes(value);
}

/** ISO time Beacon stopped updating this utility, or null while it still does. */
export function pausedMeta(utilityId: string): {
  updatesPausedSince: string | null;
} {
  return {
    updatesPausedSince: updatesPausedSince(utilityId)?.toISOString() ?? null,
  };
}

function publicUtility(utility: UtilityConfig) {
  return {
    id: utility.id,
    name: utility.name,
    shortName: utility.shortName,
    sourceType: utility.sourceType,
    municipalities: utility.municipalities,
    capabilities: utility.capabilities,
    schedule: utility.schedule,
    ...pausedMeta(utility.id),
    historyAvailable: historyAvailableFor(utility.sourceType),
    provenance: utility.provenance,
  };
}

export function handleUtilitiesRequest(_request: Request): Response {
  const utilities = listActiveUtilities().map(publicUtility);
  return envelopeResponse(
    utilities,
    { count: utilities.length },
    UTILITIES_CACHE_CONTROL,
  );
}

function publicAdvisory(advisory: Outage) {
  return {
    id: advisory.id,
    kind: advisory.kind,
    feeder: advisory.feeder,
    area: advisory.area,
    status: advisory.status,
    consumers: advisory.consumers,
    purpose: advisory.purpose,
    startsAt: advisory.startsAt,
    endsAt: advisory.endsAt,
    ...(advisory.restoredAheadAt
      ? { restoredAheadAt: advisory.restoredAheadAt }
      : {}),
  };
}

const barangaysByCityCache = new WeakMap<object, Map<string, string[]>>();

function mapBarangaysByCity(source: {
  barangays: { pcode: string; cityPcode: string }[];
}): Map<string, string[]> {
  const cached = barangaysByCityCache.get(source);
  if (cached) return cached;
  const map = new Map<string, string[]>();
  for (const row of source.barangays) {
    const list = map.get(row.cityPcode) ?? [];
    list.push(row.pcode);
    map.set(row.cityPcode, list);
  }
  barangaysByCityCache.set(source, map);
  return map;
}

async function barangaysByCity(
  utilityId: string,
): Promise<Map<string, string[]>> {
  const source = isFullGeoBundleLoaded()
    ? getPsgcGazetteer()
    : await loadUtilityGeoSlice(utilityId);
  return source ? mapBarangaysByCity(source) : new Map();
}

function resolvedBarangayPcodes(
  outage: AreaOverlayOutage,
  barangays: Map<string, string[]>,
): string[] {
  const pcodes = new Set<string>();
  for (const municipality of outage.municipalities) {
    if (municipality.scope.kind === "included") {
      for (const barangay of municipality.scope.barangays) {
        if (barangay.pcode) pcodes.add(barangay.pcode);
      }
      continue;
    }
    if (
      municipality.scope.kind === "whole" ||
      municipality.scope.kind === "excluded"
    ) {
      const pcode = municipality.pcode;
      const expanded = pcode ? (barangays.get(pcode) ?? []) : [];
      if (expanded.length > 0) {
        for (const barangayPcode of expanded) pcodes.add(barangayPcode);
      } else if (pcode) {
        pcodes.add(pcode);
      }
    }
  }
  return [...pcodes].sort();
}

function publicScope(scope: {
  kind: "whole" | "partial" | "included" | "excluded";
  areas?: [string, ...string[]];
}) {
  return scope.kind === "included" || scope.kind === "excluded"
    ? { kind: scope.kind, ...(scope.areas ? { areas: scope.areas } : {}) }
    : { kind: scope.kind };
}

function publicResolvedArea(
  outage: AreaOverlayOutage,
  barangays: Map<string, string[]>,
) {
  return {
    outageId: outage.outageId,
    kind: outage.kind,
    ongoing: outage.ongoing,
    resolvedRecently: outage.resolvedRecently,
    ...(outage.unconfirmed ? { unconfirmed: true } : {}),
    placedBy: outage.placedBy,
    pcodes: resolvedBarangayPcodes(outage, barangays),
    municipalities: outage.municipalities.map((municipality) => ({
      pcode: municipality.pcode,
      name: municipality.name,
      scope: publicScope(municipality.scope),
      barangays:
        municipality.scope.kind === "included" ||
        municipality.scope.kind === "excluded"
          ? municipality.scope.barangays.map((barangay) => ({
              pcode: barangay.pcode,
              name: barangay.name,
              scope: publicScope(barangay.scope),
            }))
          : [],
    })),
    unresolved: outage.unresolved,
  };
}

function publicUnmapped(advisory: UnmappedAdvisory) {
  return {
    kind: advisory.kind,
    id: advisory.id,
    area: advisory.area,
    startsAt: advisory.startsAt,
    endsAt: advisory.endsAt,
  };
}

function publicPlanned(planned: PlannedAdvisory) {
  return {
    id: planned.id,
    feeder: planned.feeder,
    area: planned.area,
    consumers: planned.consumers,
    startsAt: planned.startsAt,
    endsAt: planned.endsAt,
  };
}

function publicNotice(notice: BarangayNotice) {
  return {
    kind: notice.kind,
    id: notice.id,
    feeder: notice.feeder,
    area: notice.area,
    startsAt: notice.startsAt,
    endsAt: notice.endsAt,
    ...(notice.unconfirmed ? { unconfirmed: true } : {}),
  };
}

function publicBarangayPlanned(planned: BarangayPlanned) {
  return {
    id: planned.id,
    feeder: planned.feeder,
    area: planned.area,
    consumers: planned.consumers,
    startsAt: planned.startsAt,
    endsAt: planned.endsAt,
  };
}

function validateUtility(url: URL): string | Response {
  const utilityId = url.searchParams.get("utility") ?? DEFAULT_UTILITY_ID;
  if (!isActiveUtility(utilityId)) {
    return errorResponse(
      400,
      "INVALID_UTILITY",
      "utility must be an active utility id",
    );
  }
  return utilityId;
}

export async function handleOutagesRequest(
  request: Request,
  services?: OutageApiServices,
): Promise<Response> {
  const url = new URL(request.url);
  const utility = validateUtility(url);
  if (utility instanceof Response) return utility;
  const utilityId = utility;

  const rawPeriod = url.searchParams.get("period") ?? "today";
  if (!isOutagePeriod(rawPeriod)) {
    return errorResponse(
      400,
      "INVALID_PERIOD",
      `period must be one of ${OUTAGE_PERIODS.join(", ")}`,
    );
  }
  const period = rawPeriod;

  try {
    const resolvedServices = services ?? (await getOutageServices());
    const [feed, overlay, barangays] = await Promise.all([
      resolvedServices.feed.getFeed(period, utilityId),
      resolvedServices.overlay.getOverlay(period, utilityId),
      barangaysByCity(utilityId),
    ]);

    const range = periodRange(period, new Date());
    const advisories = [...feed.unscheduled, ...feed.scheduled].map(
      publicAdvisory,
    );
    const resolvedAreas = overlay.map((outage) =>
      publicResolvedArea(outage, barangays),
    );

    return envelopeResponse(
      {
        utilityId,
        period,
        range: {
          from: range.from.toISOString(),
          to: range.to.toISOString(),
        },
        feedStatus: {
          unscheduled: feed.unscheduled.length,
          scheduled: feed.scheduled.length,
        },
        advisories,
        resolvedAreas,
        unresolvedCount: overlay.reduce(
          (count, outage) => count + outage.unresolved.length,
          0,
        ),
      },
      { utilityId, period, ...pausedMeta(utilityId) },
    );
  } catch (error) {
    console.error("open-data-api: outages request failed", error);
    return errorResponse(500, "INTERNAL_ERROR", "Internal server error");
  }
}

export async function handleUptimeRequest(
  request: Request,
  services?: UptimeApiServices,
): Promise<Response> {
  const url = new URL(request.url);
  const utility = validateUtility(url);
  if (utility instanceof Response) return utility;
  const utilityId = utility;

  const rawWindow = url.searchParams.get("window") ?? "30d";
  if (!isUptimeWindow(rawWindow)) {
    return errorResponse(
      400,
      "INVALID_WINDOW",
      `window must be one of ${UPTIME_WINDOWS.join(", ")}`,
    );
  }
  const window = rawWindow;

  const rawPcode = url.searchParams.get("pcode");
  let pcode: string | undefined;
  if (rawPcode !== null) {
    const normalized = normalizeLegacyPcode(rawPcode);
    if (!normalized || !isPsgc(normalized)) {
      return errorResponse(
        400,
        "INVALID_PCODE",
        "pcode must be a valid 10-digit PSGC",
      );
    }
    pcode = normalized;
  }

  try {
    const uptime = services?.uptime ?? (await getOutageServices()).uptime;

    if (pcode) {
      const report = await uptime.getBarangayUptime(window, pcode, utilityId);
      if (!report) {
        return errorResponse(
          404,
          "NOT_FOUND",
          `no uptime for pcode ${pcode} in utility ${utilityId}`,
        );
      }
      return envelopeResponse(
        {
          utilityId,
          window: report.window,
          from: report.from,
          to: report.to,
          bucketMs: report.bucketMs,
          coverageStart: report.coverageStart,
          outageRecord: report.outageRecord,
          barangay: {
            pcode: report.barangay.pcode,
            name: report.barangay.name,
            municipality: report.barangay.municipality,
            feeders: report.barangay.feeders,
          },
          bars: report.bars,
          uptimePct: report.uptimePct,
          downtimeMs: report.downtimeMs,
          outages: report.outages,
          possibleOutages: report.possibleOutages,
          notices: report.notices.map(publicNotice),
          planned: report.planned.map(publicBarangayPlanned),
        },
        {
          utilityId,
          window,
          mode: "barangay",
          pcode,
          ...pausedMeta(utilityId),
        },
      );
    }

    const report = await uptime.getUptime(window, utilityId);
    const barangays = await uptime.listBarangays(utilityId);

    return envelopeResponse(
      {
        utilityId,
        window: report.window,
        from: report.from,
        to: report.to,
        bucketMs: report.bucketMs,
        coverageStart: report.coverageStart,
        outageRecord: report.outageRecord,
        feeders: report.feeders,
        planned: report.planned.map(publicPlanned),
        unmapped: report.unmapped.map(publicUnmapped),
        unmappedCount: report.unmapped.length,
        barangayCount: barangays.length,
      },
      { utilityId, window, mode: "summary", ...pausedMeta(utilityId) },
    );
  } catch (error) {
    console.error("open-data-api: uptime request failed", error);
    return errorResponse(500, "INTERNAL_ERROR", "Internal server error");
  }
}
