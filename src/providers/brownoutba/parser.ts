import { load } from "cheerio";
import { parseClockTime } from "../../outages/advisory/time.ts";
import type {
  Advisory,
  AdvisoryKind,
  AdvisoryState,
} from "../../outages/advisory/types.ts";
import { PHT_OFFSET_MS } from "../../outages/periods.ts";

export interface BrownoutbaParseOptions {
  providerSlug: string;
  utilityId: string;
  now: Date;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const WINDOW_RE =
  /^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{1,2}:\d{2}\s*[AP]M)\s*[-–—−]\s*([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{1,2}:\d{2}\s*[AP]M)$/i;

const NEXT_FLIGHT_RE = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

const slugifyProvider = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const MAX_CARDS = 200;
const MAX_TEXT_LENGTH = 4000;

const phtMs = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
) => Date.UTC(year, month - 1, day, hour, minute) - PHT_OFFSET_MS;

const clockParts = (value: string): [number, number] | null => {
  const match = /^(\d{1,2}):(\d{2})\s*[AaPp][Mm]$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
  const clock = parseClockTime(value);
  if (!clock) return null;
  const [h, m] = clock.split(":").map(Number);
  return [h, m];
};

const validCalendarDate = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const INVALID_WINDOW = {
  startsAt: null,
  endsAt: null,
  timesConsistent: false,
};

function parseWindow(
  text: string,
  now: Date,
): {
  startsAt: Date | null;
  endsAt: Date | null;
  timesConsistent: boolean;
} | null {
  const match = WINDOW_RE.exec(normalize(text));
  if (!match) return null;
  const [, startMon, startDay, startClock, endMon, endDay, endClock] = match;
  const startMonth = MONTHS[startMon.toLowerCase()];
  const endMonth = MONTHS[endMon.toLowerCase()];
  const startTime = clockParts(startClock);
  const endTime = clockParts(endClock);
  if (!startMonth || !endMonth || !startTime || !endTime) {
    return INVALID_WINDOW;
  }

  const startDayNum = Number(startDay);
  const endDayNum = Number(endDay);
  const [startHour, startMinute] = startTime;
  const [endHour, endMinute] = endTime;

  const nowPhtYear = new Date(now.getTime() + PHT_OFFSET_MS).getUTCFullYear();
  let startYear = 0;
  let closest = Number.POSITIVE_INFINITY;
  for (const year of [nowPhtYear - 1, nowPhtYear, nowPhtYear + 1]) {
    if (!validCalendarDate(year, startMonth, startDayNum)) continue;
    const diff = Math.abs(
      phtMs(year, startMonth, startDayNum, startHour, startMinute) -
        now.getTime(),
    );
    if (diff < closest) {
      closest = diff;
      startYear = year;
    }
  }
  if (startYear === 0) return INVALID_WINDOW;

  const endYear = endMonth < startMonth ? startYear + 1 : startYear;
  if (!validCalendarDate(endYear, endMonth, endDayNum)) {
    return INVALID_WINDOW;
  }
  const startMs = phtMs(
    startYear,
    startMonth,
    startDayNum,
    startHour,
    startMinute,
  );
  let endMs = phtMs(endYear, endMonth, endDayNum, endHour, endMinute);
  if (
    endMs <= startMs &&
    endMonth === startMonth &&
    endDayNum === startDayNum
  ) {
    endMs += 24 * 60 * 60 * 1000;
  }
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return INVALID_WINDOW;
  }
  return {
    startsAt: new Date(startMs),
    endsAt: new Date(endMs),
    timesConsistent: true,
  };
}

function hashId(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const positive = hash & 0x7fffffff;
  return positive || 1;
}

function asString(value: unknown): string {
  return typeof value === "string" ? normalize(value) : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asString(item)).filter(Boolean);
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseIsoWindow(
  startValue: unknown,
  endValue: unknown,
  kind: AdvisoryKind,
): {
  startsAt: Date | null;
  endsAt: Date | null;
  timesConsistent: boolean;
} {
  const startsAt = parseIsoDate(startValue);
  const hasEnd = typeof endValue === "string" && endValue.trim().length > 0;
  const endsAt = hasEnd ? parseIsoDate(endValue) : null;
  if (!startsAt) return INVALID_WINDOW;
  if (hasEnd && !endsAt) return INVALID_WINDOW;
  if (kind === "scheduled") {
    if (!endsAt || endsAt.getTime() <= startsAt.getTime()) {
      return INVALID_WINDOW;
    }
    return { startsAt, endsAt, timesConsistent: true };
  }
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
    return INVALID_WINDOW;
  }
  return { startsAt, endsAt, timesConsistent: true };
}

function classifyOutageType(rawType: string): {
  kind: AdvisoryKind;
  state: AdvisoryState;
} {
  const lower = rawType.toLowerCase();
  if (lower === "scheduled") {
    return { kind: "scheduled", state: "scheduled" };
  }
  if (lower === "cancelled" || lower === "canceled") {
    return { kind: "scheduled", state: "cancelled" };
  }
  if (lower === "restored" || lower === "resolved") {
    return { kind: "unscheduled", state: "restored" };
  }
  return { kind: "unscheduled", state: "ongoing" };
}

function extractNextFlightPayload(html: string): string {
  const chunks: string[] = [];
  for (const match of html.matchAll(NEXT_FLIGHT_RE)) {
    try {
      chunks.push(JSON.parse(`"${match[1]}"`));
    } catch {
      // Ignore malformed flight chunks.
    }
  }
  return chunks.join("");
}

function extractJsonArray(payload: string, key: string): unknown[] | null {
  const marker = `"${key}":[`;
  let searchFrom = 0;
  while (searchFrom < payload.length) {
    const markerIndex = payload.indexOf(marker, searchFrom);
    if (markerIndex === -1) return null;
    const start = markerIndex + marker.length - 1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let index = start; index < payload.length; index++) {
      const ch = payload[index];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "[") {
        depth += 1;
      } else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          end = index + 1;
          break;
        }
      }
    }
    if (end !== -1) {
      try {
        const parsed: unknown = JSON.parse(payload.slice(start, end));
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Continue searching in case an earlier substring was inside prose.
      }
    }
    searchFrom = start + 1;
  }
  return null;
}

function parseOutageRecord(
  item: Record<string, unknown>,
  options: BrownoutbaParseOptions,
): Advisory | null {
  const provider = asString(item.provider) || asString(item.source);
  if (!provider || slugifyProvider(provider) !== options.providerSlug) {
    return null;
  }
  const city = asString(item.city) || asString(item.municipality);
  const barangays = asStringArray(item.barangays);
  const barangay = asString(item.barangay);
  const barangayText = barangays.length > 0 ? barangays.join(", ") : barangay;
  const area =
    city && barangayText ? `${city}: ${barangayText}` : city || barangayText;
  if (!area) return null;

  const { kind, state } = classifyOutageType(asString(item.type));
  const window = parseIsoWindow(item.startTime, item.endTime, kind);
  const rawId = asString(item.id) || asString(item.externalId);
  const idSeed = rawId
    ? `${options.utilityId}|${kind}|${rawId}`
    : `${options.utilityId}|${kind}|${area}|${asString(item.startTime)}`;

  return {
    id: hashId(idSeed),
    kind,
    state,
    utilityId: options.utilityId,
    feederRaw: "",
    feeder: null,
    area: area.slice(0, MAX_TEXT_LENGTH),
    reason: asString(item.reason).slice(0, MAX_TEXT_LENGTH),
    consumers: null,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    timesConsistent: window.timesConsistent,
  };
}

function parseScheduledRecord(
  item: Record<string, unknown>,
  options: BrownoutbaParseOptions,
  implicitSlug?: string,
): Advisory | null {
  const source = asString(item.source) || asString(item.provider);
  const slug = source ? slugifyProvider(source) : implicitSlug;
  if (!slug || slug !== options.providerSlug) return null;

  const city = asString(item.city) || asString(item.municipality);
  const barangays = asStringArray(item.barangays);
  const barangay = asString(item.barangay);
  const barangayText = barangays.length > 0 ? barangays.join(", ") : barangay;
  const area =
    city && barangayText ? `${city}: ${barangayText}` : city || barangayText;
  if (!area) return null;

  const window = parseIsoWindow(item.startTime, item.endTime, "scheduled");
  const rawId = asString(item.id) || asString(item.externalId);
  const idSeed = rawId
    ? `${options.utilityId}|scheduled|${rawId}`
    : `${options.utilityId}|scheduled|${area}|${asString(item.startTime)}`;

  return {
    id: hashId(idSeed),
    kind: "scheduled",
    state: "scheduled",
    utilityId: options.utilityId,
    feederRaw: "",
    feeder: null,
    area: area.slice(0, MAX_TEXT_LENGTH),
    reason: asString(item.reason).slice(0, MAX_TEXT_LENGTH),
    consumers: null,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    timesConsistent: window.timesConsistent,
  };
}

/**
 * The page isn't one we can read, so it says nothing about current outages.
 * Callers must treat it as a failed fetch, never as an empty list: the poller
 * withdraws ongoing outages that are missing from a successful fetch.
 */
export class BrownoutbaPageError extends Error {
  constructor(detail: string) {
    super(`brownoutba: unrecognized page (${detail})`);
    this.name = "BrownoutbaPageError";
  }
}

/** Whether a row still has the fields we read: a place, a start, a utility. */
function hasKnownShape(item: unknown, needsSource: boolean): boolean {
  if (!item || typeof item !== "object") return false;
  const row = item as Record<string, unknown>;
  const hasSource = Boolean(asString(row.provider) || asString(row.source));
  const hasPlace = Boolean(
    asString(row.city) ||
      asString(row.municipality) ||
      asString(row.barangay) ||
      asStringArray(row.barangays).length > 0,
  );
  return hasPlace && "startTime" in row && (hasSource || !needsSource);
}

/** Reads a list the homepage always includes, even when it is empty. */
function requireRows(
  payload: string,
  key: string,
  needsSource = true,
): unknown[] {
  const rows = extractJsonArray(payload, key);
  if (!rows) throw new BrownoutbaPageError(`"${key}" list is missing`);
  if (rows.length > 0 && !rows.some((row) => hasKnownShape(row, needsSource))) {
    throw new BrownoutbaPageError(`"${key}" rows have an unknown format`);
  }
  return rows;
}

function parseNextFlightAdvisories(
  html: string,
  options: BrownoutbaParseOptions,
): Advisory[] | null {
  const payload = extractNextFlightPayload(html);
  if (!payload) return null;

  const outages = requireRows(payload, "outages");
  const utilityAdvisories = requireRows(payload, "utilityAdvisories");
  const meralcoAdvisories =
    options.providerSlug === "meralco"
      ? requireRows(payload, "meralcoAdvisories", false)
      : [];

  const advisories: Advisory[] = [];
  const seen = new Set<string>();
  const pushUnique = (advisory: Advisory | null) => {
    if (!advisory || advisories.length >= MAX_CARDS) return;
    const key = `${advisory.kind}:${advisory.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    advisories.push(advisory);
  };

  for (const item of outages) {
    if (item && typeof item === "object") {
      pushUnique(parseOutageRecord(item as Record<string, unknown>, options));
    }
  }
  for (const item of utilityAdvisories) {
    if (item && typeof item === "object") {
      pushUnique(
        parseScheduledRecord(item as Record<string, unknown>, options),
      );
    }
  }
  for (const item of meralcoAdvisories) {
    if (item && typeof item === "object") {
      pushUnique(
        parseScheduledRecord(
          item as Record<string, unknown>,
          options,
          "meralco",
        ),
      );
    }
  }
  return advisories;
}

function parseAdvisoryCardsHtml(
  html: string,
  options: BrownoutbaParseOptions,
): Advisory[] {
  const $ = load(html);
  if ($('section[id^="provider-"]').length === 0) {
    throw new BrownoutbaPageError("no outage data found");
  }
  const section = $("section").filter(
    (_, element) =>
      $(element).attr("id") === `provider-${options.providerSlug}`,
  );
  if (section.length === 0) return [];

  let cards = section.find(".mt-3.space-y-3 > div");
  if (cards.length === 0) cards = section.find(".space-y-3 > div");

  const advisories: Advisory[] = [];
  cards.each((index, element) => {
    if (index >= MAX_CARDS) return false;
    const card = $(element);
    const municipality = normalize(card.find("p").first().text());
    if (!municipality) return;

    const barangays = normalize(
      card
        .find("p")
        .filter((__, node) => /^Barangays:/i.test(normalize($(node).text())))
        .first()
        .text()
        .replace(/^\s*Barangays:\s*/i, ""),
    );
    const area = barangays ? `${municipality}: ${barangays}` : municipality;

    const detail = card.find(".mt-3.space-y-2").first();
    const spans = detail.length > 0 ? detail.find("span") : card.find("span");
    let timeText = "";
    let reason = "";
    spans.each((__, node) => {
      const text = normalize($(node).text());
      if (!text) return;
      if (!timeText && WINDOW_RE.test(text)) {
        timeText = text;
        return;
      }
      if (detail.length > 0) {
        reason = text;
      } else if (
        !/^Barangays:/i.test(text) &&
        text !== municipality &&
        text !== options.providerSlug.toUpperCase()
      ) {
        reason = text;
      }
    });
    if (!timeText) return;

    const window = parseWindow(timeText, options.now);
    if (!window) return;

    advisories.push({
      id: hashId(`${options.utilityId}|${municipality}|${timeText}|${area}`),
      kind: "scheduled",
      state: "scheduled",
      utilityId: options.utilityId,
      feederRaw: "",
      feeder: null,
      area: area.slice(0, MAX_TEXT_LENGTH),
      reason: reason.slice(0, MAX_TEXT_LENGTH),
      consumers: null,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      timesConsistent: window.timesConsistent,
    });
  });

  return advisories;
}

/** Throws `BrownoutbaPageError` when the page can't be read. */
export function parseBrownoutbaHtml(
  html: string,
  options: BrownoutbaParseOptions,
): Advisory[] {
  const fromFlight = parseNextFlightAdvisories(html, options);
  if (fromFlight !== null) return fromFlight;
  return parseAdvisoryCardsHtml(html, options);
}
