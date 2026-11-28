const NUMBERED = /^(feeder|circuit)\s+0*(\d+)([a-z])?$/i;

export function normalizeFeederId(raw: string): string | null {
  const text = raw.trim().replace(/\s+/g, " ");
  const numbered = NUMBERED.exec(text);
  if (numbered) {
    const [, kind, digits, suffix] = numbered;
    return `${kind.toUpperCase()}_${digits.padStart(2, "0")}${suffix?.toUpperCase() ?? ""}`;
  }
  if (/^dalicno$/i.test(text)) return "FEEDER_DALICNO";
  return null;
}
