import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  CircleCheck,
  CircleHelp,
  X,
  Zap,
  ZapOff,
} from "lucide-react";
import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import type { AreaOverlayOutage } from "./area-overlay.ts";
import type { AreaLabels } from "./sheet.ts";
import { areaStatus } from "./summary.ts";
import { Button } from "./ui/button";

export interface PeekedArea {
  pcode: string;
  level: "province" | "city" | "barangay";
  labels: AreaLabels;
}

/** Whether an area has an outage now, as one line with an icon. */
export function AreaStatusLine({
  overlay,
  pcode,
  barangaysByCity,
  paused = false,
  className = "",
}: {
  overlay: readonly AreaOverlayOutage[];
  pcode: string;
  barangaysByCity?: BarangaysByCity;
  /** Updates are paused, so nothing current is known. */
  paused?: boolean;
  className?: string;
}) {
  const status = areaStatus(overlay, pcode, barangaysByCity);
  const ongoing = status.ongoing.length;
  const [Icon, tone, text] =
    ongoing > 0
      ? [
          ZapOff,
          "text-rose-600 dark:text-rose-400",
          ongoing === 1 ? "1 ongoing outage" : `${ongoing} ongoing outages`,
        ]
      : paused
        ? [CircleHelp, "text-muted-foreground", "Updates paused"]
        : status.restored.length > 0
          ? [
              CircleCheck,
              "text-emerald-600 dark:text-emerald-400",
              "Power restored",
            ]
          : [Zap, "text-(--lagoon-deep)", "No outage reported now"];
  return (
    <p className={`flex items-center gap-1.5 ${className}`}>
      <Icon aria-hidden="true" className={`size-3.5 shrink-0 ${tone}`} />
      {text}
    </p>
  );
}

/**
 * A tapped area on a phone, where there is no hover: a card at the bottom of
 * the map. The sheet opens only from "Details".
 */
export default function AreaPeek({
  area,
  overlay,
  barangaysByCity,
  paused,
  onDetails,
  onClose,
}: {
  area: PeekedArea;
  overlay: readonly AreaOverlayOutage[];
  barangaysByCity?: BarangaysByCity;
  paused?: boolean;
  onDetails: () => void;
  onClose: () => void;
}) {
  const place = [area.labels.secondary, area.labels.tertiary]
    .filter(Boolean)
    .join(", ");

  return (
    <section
      data-slot="area-peek"
      aria-label={`${area.labels.primary} details`}
      className="absolute inset-x-3 bottom-3 z-40 flex flex-col gap-3 rounded-none border border-[var(--input)] bg-popover p-4 text-popover-foreground shadow-none"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-sm font-semibold">
            {area.labels.primary}
          </p>
          {place && (
            <p className="truncate text-xs text-muted-foreground">{place}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="-m-1 cursor-pointer rounded-none p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      <AreaStatusLine
        overlay={overlay}
        pcode={area.pcode}
        barangaysByCity={barangaysByCity}
        paused={paused}
        className="text-sm"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onDetails}>
          Details
        </Button>
        {area.level === "barangay" && (
          <Button size="sm" variant="outline" asChild>
            <Link to="/uptime" search={{ b: area.pcode }}>
              Power history
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>
    </section>
  );
}
