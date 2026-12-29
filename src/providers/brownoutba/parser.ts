import { load } from "cheerio";
import { parseClockTime } from "../../outages/advisory/time.ts";
import type { Advisory } from "../../outages/advisory/types.ts";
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

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();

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

export function parseBrownoutbaHtml(
  html: string,
  options: BrownoutbaParseOptions,
): Advisory[] {
  const $ = load(html);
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
