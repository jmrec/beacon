const PHT_OFFSET = "+08:00";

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

const pad = (n: number) => String(n).padStart(2, "0");

export function parseDateTime(value: string): Date | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
      value.trim(),
    );
  if (!match) return null;
  const [, y, mo, d, h, mi, s = "00"] = match;
  return validDate(`${y}-${mo}-${d}T${h}:${mi}:${s}${PHT_OFFSET}`);
}

export function parseScheduleDay(value: string): string | null {
  const match = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})$/.exec(
    value.trim(),
  );
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  if (!month) return null;
  return `${match[3]}-${pad(month)}-${pad(Number(match[2]))}`;
}

export function parseClockTime(value: string): string | null {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])$/.exec(value.trim());
  if (!match) return null;
  let hour = Number(match[1]) % 12;
  if (match[3].toLowerCase() === "pm") hour += 12;
  return `${pad(hour)}:${match[2] ?? "00"}:00`;
}

export function parseScheduleWindow(
  day: string,
  off: string,
  restored: string,
): { startsAt: Date | null; endsAt: Date | null } {
  const date = parseScheduleDay(day);
  const offTime = parseClockTime(off);
  if (!date || !offTime) return { startsAt: null, endsAt: null };
  const startsAt = validDate(`${date}T${offTime}${PHT_OFFSET}`);
  const restoredTime = parseClockTime(restored);
  if (!startsAt || !restoredTime) return { startsAt, endsAt: null };
  let endsAt = validDate(`${date}T${restoredTime}${PHT_OFFSET}`);
  if (endsAt && endsAt <= startsAt) {
    endsAt = new Date(endsAt.getTime() + 24 * 60 * 60 * 1000);
  }
  return { startsAt, endsAt };
}

function validDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}
