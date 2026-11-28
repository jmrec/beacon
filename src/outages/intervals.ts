export interface Interval {
  start: number;
  end: number;
}

export function clip(
  intervals: readonly Interval[],
  from: number,
  to: number,
): Interval[] {
  return intervals
    .map((i) => ({ start: Math.max(i.start, from), end: Math.min(i.end, to) }))
    .filter((i) => i.end > i.start);
}

export function merge(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const interval of sorted) {
    const last = out[out.length - 1];
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      out.push({ ...interval });
    }
  }
  return out;
}

export function subtract(
  intervals: readonly Interval[],
  minus: readonly Interval[],
): Interval[] {
  let result = merge(intervals);
  for (const cut of merge(minus)) {
    result = result.flatMap((i) => {
      if (cut.end <= i.start || cut.start >= i.end) return [i];
      const parts: Interval[] = [];
      if (cut.start > i.start) parts.push({ start: i.start, end: cut.start });
      if (cut.end < i.end) parts.push({ start: cut.end, end: i.end });
      return parts;
    });
  }
  return result;
}

export function totalMs(intervals: readonly Interval[]): number {
  return intervals.reduce((sum, i) => sum + (i.end - i.start), 0);
}

export function overlapMs(
  intervals: readonly Interval[],
  from: number,
  to: number,
): number {
  return totalMs(clip(intervals, from, to));
}
