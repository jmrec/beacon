import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import type { Outage, OutageFeed } from "#/outages/types.ts";
import type { AreaOverlayOutage } from "./area-overlay";

interface UnresolvedEntry {
  key: string;
  feeder: string;
  state: string;
  areas: string[];
}

function collect(
  overlay: readonly AreaOverlayOutage[],
  feed: OutageFeed,
): UnresolvedEntry[] {
  const byKey = new Map<string, Outage>(
    [...feed.unscheduled, ...feed.scheduled].map((o) => [
      `${o.kind}:${o.id}`,
      o,
    ]),
  );
  return overlay
    .filter((o) => o.unresolved.length > 0)
    .map((o) => ({
      key: o.key,
      feeder: byKey.get(o.key)?.feeder ?? "Unknown feeder",
      state: o.ongoing ? "Ongoing" : "Restored",
      areas: o.unresolved,
    }));
}

export default function UnresolvedAreas({
  overlay,
  outages,
}: {
  overlay: readonly AreaOverlayOutage[];
  outages: OutageFeed;
}) {
  const entries = useMemo(() => collect(overlay, outages), [overlay, outages]);
  if (entries.length === 0) return null;

  const total = entries.reduce((sum, e) => sum + e.areas.length, 0);

  return (
    <details className="group absolute left-3 top-3 z-10 w-72 max-w-[calc(100%-5rem)] rounded-none border border-[var(--input)] bg-card text-xs text-card-foreground shadow-none">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-semibold [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        {total} {total === 1 ? "area" : "areas"} not shown on map
      </summary>
      <div className="max-h-[40vh] overflow-y-auto border-t px-3 py-2">
        <p className="mb-2 text-muted-foreground">
          These outages name areas we couldn't place on the map.
        </p>
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => (
            <li key={entry.key}>
              <p className="font-medium">
                {entry.feeder} · {entry.state}
              </p>
              <ul className="text-muted-foreground">
                {entry.areas.map((area) => (
                  <li key={area} className="break-words">
                    {area}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
