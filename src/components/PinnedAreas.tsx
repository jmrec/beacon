import { useQueries } from "@tanstack/react-query";
import { Link, useHydrated, useSearch } from "@tanstack/react-router";
import { cn } from "cn";
import { MapPin, PinOff, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import HomeAreaDialog from "#/components/HomeAreaDialog.tsx";
import {
  areaUtilityIds,
  type HomeArea,
  MAX_PINNED_AREAS,
  pinArea,
  preferredUtilityForArea,
  readPinnedAreas,
  unpinArea,
  useHomeAreaPcode,
  usePinnedAreas,
} from "#/components/home-area.ts";
import { areaLevelOf, type SheetNode } from "#/components/sheet.ts";
import {
  areaStatus,
  areaStatusText,
  areaSubline,
  combineAreaStatus,
  pickUptimeReport,
  WINDOW_TEXT,
} from "#/components/summary.ts";
import { Button } from "#/components/ui/button.tsx";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "#/components/ui/empty.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import {
  getBarangayUptime,
  getOutageOverlay,
  getUtilityGeo,
} from "#/outages/outage.functions.ts";
import type { UptimeWindow } from "#/outages/uptime.ts";
import { reportedOutagesLabel, uptimeLabel } from "#/outages/uptime-format.ts";
import { getUtility, outageRecordOf } from "#/outages/utilities.ts";

const LINK =
  "inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-(--ed-red) hover:underline";

function mapLink(area: HomeArea): string {
  const node: SheetNode = { kind: "area", ...area };
  return JSON.stringify([node]);
}

export default function PinnedAreas({ window }: { window: UptimeWindow }) {
  const hydrated = useHydrated();
  const allPins = usePinnedAreas();
  const [adding, setAdding] = useState(false);
  const full = allPins.length >= MAX_PINNED_AREAS;
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const addRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Where focus goes once the unpinned row is gone.
  const focusAfter = useRef<string | null | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list changes
  useEffect(() => {
    const target = focusAfter.current;
    if (target === undefined) return;
    focusAfter.current = undefined;
    const row = target
      ? listRef.current?.querySelector<HTMLElement>(
          `[data-unpin="${CSS.escape(target)}"]`,
        )
      : null;
    (row ?? addRef.current ?? noteRef.current)?.focus();
  }, [allPins]);

  // Clear first, then set on the next frame, so identical text is spoken again.
  const announce = (set: (text: string) => void, text: string) => {
    set("");
    requestAnimationFrame(() => set(text));
  };

  const unpin = (area: HomeArea) => {
    const i = allPins.findIndex((a) => a.pcode === area.pcode);
    const rest = allPins.filter((a) => a.pcode !== area.pcode);
    // Only move focus when this click really removed a row.
    const present = readPinnedAreas().some((a) => a.pcode === area.pcode);
    if (unpinArea(area.pcode)) {
      if (present) focusAfter.current = (rest[i] ?? rest[i - 1])?.pcode ?? null;
      announce(setMessage, `Unpinned ${area.labels.primary}`);
    } else {
      announce(setMessage, "Couldn't save the change");
    }
  };

  return (
    <section
      aria-labelledby="pinned-heading"
      className="flex flex-col gap-4 border-b border-(--line) pb-10"
    >
      <output className="sr-only">{message}</output>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2
          id="pinned-heading"
          className="display-title text-2xl font-bold tracking-[-0.02em] text-(--sea-ink)"
        >
          Pinned areas
        </h2>
        {hydrated && !full && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            ref={addRef}
            onClick={() => {
              setError("");
              setMessage("");
              setAdding(true);
            }}
            className="cursor-pointer"
          >
            <Plus aria-hidden="true" />
            Add area
          </Button>
        )}
      </div>

      {!hydrated ? (
        <Skeleton aria-hidden="true" className="h-16 w-full" />
      ) : allPins.length === 0 ? (
        <Empty className="rounded-none border border-dashed border-(--line) p-6 md:p-6">
          <EmptyHeader>
            <EmptyDescription>
              Pin the places you care about, like family or work, to see their
              outages here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul
          ref={listRef}
          className="flex flex-col divide-y divide-(--line) rounded-none border border-(--line) bg-(--surface-strong)"
        >
          {allPins.map((area) => (
            <PinnedRow
              key={area.pcode}
              area={area}
              window={window}
              onUnpin={() => unpin(area)}
            />
          ))}
        </ul>
      )}
      {full && (
        <p
          ref={noteRef}
          tabIndex={-1}
          className="text-sm text-(--sea-ink-soft)"
        >
          You can pin up to {MAX_PINNED_AREAS} areas. Unpin one to add another.
        </p>
      )}

      <HomeAreaDialog
        open={adding}
        title="Pin an area"
        description="Pick a barangay, municipality, or province to keep an eye on. It will show on this page."
        changing
        allowLocate={false}
        error={error}
        // The Add button disappears when the 20th pin fills the list.
        onCloseAutoFocus={(e) => {
          if (!addRef.current) {
            e.preventDefault();
            noteRef.current?.focus();
          }
        }}
        onChoose={(area) => {
          const name = area.labels.primary;
          const result = pinArea(area);
          if (result === "failed" || result === "full") {
            announce(setError, `Couldn't pin ${name}. Try again.`);
            return;
          }
          announce(
            setMessage,
            result === "added" ? `Pinned ${name}` : `${name} is already pinned`,
          );
          setAdding(false);
        }}
        onSkip={() => setAdding(false)}
      />
    </section>
  );
}

function PinnedRow({
  area,
  window,
  onUnpin,
}: {
  onUnpin: () => void;
  area: HomeArea;
  window: UptimeWindow;
}) {
  const currentPcode = useHomeAreaPcode();
  const selectedUtilityId = useSearch({ from: "__root__", select: (s) => s.u });
  const utilityIds = areaUtilityIds(area);
  const overlayResults = useQueries({
    queries: utilityIds.map((id) => ({
      queryKey: ["outage-overlay", "today", id],
      queryFn: () =>
        getOutageOverlay({ data: { period: "today", utilityId: id } }),
    })),
  });
  const geoResults = useQueries({
    queries: utilityIds.map((id) => ({
      queryKey: ["utility-geo", id],
      queryFn: () => getUtilityGeo({ data: { utilityId: id } }),
      staleTime: 60 * 60_000,
      gcTime: 24 * 60 * 60_000,
    })),
  });
  const isBarangay = areaLevelOf(area.pcode) === "barangay";
  const historyResults = useQueries({
    queries: utilityIds.map((id) => ({
      queryKey: ["barangay-uptime", window, area.pcode, id],
      queryFn: () =>
        getBarangayUptime({
          data: { window, pcode: area.pcode, utilityId: id },
        }),
      enabled: isBarangay && utilityIds.length > 0,
    })),
  });

  const combined = combineAreaStatus(
    utilityIds.flatMap((utilityId, i) => {
      const overlay = overlayResults[i]?.data;
      if (!overlay) return [];
      return [
        {
          utilityId,
          status: areaStatus(
            overlay,
            area.pcode,
            geoResults[i]?.data?.barangaysByCity,
          ),
        },
      ];
    }),
  );
  const pending =
    utilityIds.length > 0 && overlayResults.some((r) => r.isPending);
  const failed =
    utilityIds.length === 0 || overlayResults.some((r) => r.isError);
  const scheduledOnly =
    utilityIds.length > 0 &&
    utilityIds.every(
      (id) => getUtility(id)?.capabilities.unscheduled === false,
    );
  const statusText = areaStatusText({
    ongoing: combined.ongoing.length,
    restored: combined.restored.length,
    pending,
    failed,
    scheduledOnly,
    partialRecord: utilityIds.some((id) => outageRecordOf(id) === "partial"),
  });
  const history = pickUptimeReport(historyResults)?.report;
  const historyText =
    history?.outageRecord === "partial"
      ? reportedOutagesLabel(history.outages)
      : history?.uptimePct != null
        ? `${uptimeLabel(history.uptimePct)} with power`
        : null;
  const name = area.labels.primary;
  const fullName = [name, area.labels.secondary].filter(Boolean).join(", ");
  const mapUtilityId = preferredUtilityForArea(area, selectedUtilityId);

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0 break-words font-semibold text-(--sea-ink)">
            {name}
          </span>
          {currentPcode === area.pcode && (
            <span className="shrink-0 rounded-none border border-(--line) px-2 text-xs text-(--sea-ink-soft)">
              Current area
            </span>
          )}
        </span>
        <span className="break-words text-xs text-(--sea-ink-soft)">
          {areaSubline(area.labels, area.pcode)}
        </span>
      </div>
      <div className="flex flex-col text-sm tabular-nums">
        {statusText ? (
          <span
            className={cn(
              "font-semibold",
              statusText === "Outage now"
                ? "text-destructive"
                : "text-(--sea-ink)",
            )}
          >
            {statusText}
          </span>
        ) : (
          <Skeleton className="h-5 w-20" />
        )}
        {isBarangay && historyText && (
          <span className="text-xs text-(--sea-ink-soft)">
            {historyText} · {WINDOW_TEXT[window as "24h" | "7d"].label}
          </span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-3">
        <Link
          to="/map"
          search={{
            v: mapLink(area),
            ...(mapUtilityId ? { u: mapUtilityId } : {}),
          }}
          aria-label={`Map for ${fullName}`}
          className={LINK}
        >
          <MapPin aria-hidden="true" className="size-4" />
          Map
        </Link>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Unpin ${fullName}`}
          data-unpin={area.pcode}
          onClick={onUnpin}
          className="cursor-pointer"
        >
          <PinOff aria-hidden="true" />
          Unpin
        </Button>
      </div>
    </li>
  );
}
