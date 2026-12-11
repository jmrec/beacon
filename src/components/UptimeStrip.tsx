import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import type { UptimeBar } from "#/outages/uptime.ts";
import { BAR_STATE_LABEL, durationLabel } from "#/outages/uptime-format.ts";

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const timeOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
});
const dayOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
});

const sameDay = (a: Date, b: Date) => dayOnly.format(a) === dayOnly.format(b);

function spanLabel(bar: UptimeBar): string {
  const end = new Date(bar.end.getTime() - 1);
  return sameDay(bar.start, end)
    ? `${dateTime.format(bar.start)}–${timeOnly.format(bar.end)}`
    : `${dateTime.format(bar.start)} – ${dateTime.format(bar.end)}`;
}

function readout(bar: UptimeBar): string {
  const state =
    bar.state === "outage"
      ? `Outage, ${durationLabel(bar.downtimeMs)} without power`
      : bar.state === "possible"
        ? "Possible outage: a notice on this feeder didn't say clearly which areas"
        : BAR_STATE_LABEL[bar.state];
  return `${spanLabel(bar)} · ${state}`;
}

const BAR_CLASS: Record<UptimeBar["state"], string> = {
  powered: "h-3/5 bg-[var(--palm)]/70",
  outage: "h-full bg-red-600 dark:bg-red-500",
  possible:
    "h-4/5 bg-[repeating-linear-gradient(135deg,rgb(217_119_6/0.85)_0_2px,rgb(217_119_6/0.3)_2px_4px)] dark:bg-[repeating-linear-gradient(135deg,rgb(251_191_36/0.85)_0_2px,rgb(251_191_36/0.3)_2px_4px)]",
  no_data: "h-3/5 border border-dashed border-[var(--sea-ink-soft)]/60",
};

export default function UptimeStrip({
  bars,
  label,
}: {
  bars: UptimeBar[];
  label: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  const indexAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = stripRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    const ratio = (event.clientX - rect.left) / rect.width;
    return Math.min(
      bars.length - 1,
      Math.max(0, Math.floor(ratio * bars.length)),
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = bars.length - 1;
    const current = active ?? last;
    const next =
      event.key === "ArrowLeft"
        ? Math.max(0, current - 1)
        : event.key === "ArrowRight"
          ? Math.min(last, current + 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  };

  const outages = bars.filter((b) => b.state === "outage").length;
  const activeBar = active === null ? null : bars[active];

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={stripRef}
        role="slider"
        tabIndex={0}
        aria-label={`${label}. ${outages} of ${bars.length} bars show an outage.`}
        aria-orientation="horizontal"
        aria-valuemin={1}
        aria-valuemax={bars.length}
        aria-valuenow={(active ?? bars.length - 1) + 1}
        aria-valuetext={readout(bars[active ?? bars.length - 1])}
        onPointerMove={(e) => setActive(indexAt(e))}
        onPointerDown={(e) => setActive(indexAt(e))}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setActive(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        className="flex h-9 cursor-crosshair touch-pan-y items-end gap-px rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--lagoon)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-base)]"
      >
        {bars.map((bar, i) => (
          <div
            key={bar.start.getTime()}
            className={`min-w-0 flex-1 rounded-[2px] transition-opacity ${BAR_CLASS[bar.state]} ${
              active !== null && active !== i ? "opacity-45" : ""
            }`}
          />
        ))}
      </div>
      <p
        aria-hidden="true"
        className="min-h-4 text-xs tabular-nums text-[var(--sea-ink-soft)]"
      >
        {activeBar ? readout(activeBar) : ""}
      </p>
    </div>
  );
}
