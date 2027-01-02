import { Link, useSearch } from "@tanstack/react-router";
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  Activity,
  ArrowLeft,
  Check,
  ChevronRight,
  House,
  Pin,
  Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BarangaysByCity } from "#/outages/geo-bundle.ts";
import {
  STATUS_LABEL,
  STATUS_TONE,
  type StatusKey,
  statusKey,
} from "#/outages/outage-status";
import { dateTimeText, flagText } from "#/outages/outage-time.ts";
import type { Outage, OutageFeed } from "#/outages/types.ts";
import { getUtility, updatesPausedSince } from "#/outages/utilities.ts";
import type { Pcode } from "#/resolver/area-types.ts";
import { benecoAreaConfig } from "../providers/beneco/area.ts";
import type { AreaOverlayOutage, PlacedBy } from "./area-overlay.ts";
import { FEEDER_CAVEAT, type FeederCoverage } from "./feeders.ts";
import {
  canBeHomeArea,
  MAX_PINNED_AREAS,
  pinArea,
  saveHomeArea,
  unpinArea,
  useHomeAreaPcode,
  usePinnedAreas,
} from "./home-area.ts";
import LateFeedNote from "./LateFeedNote.tsx";
import { useSettings } from "./settings.ts";
import {
  type AreaLevel,
  affectedAreasOf,
  affectedPcodesOf,
  areaLevelOf,
  areaNote,
  areaOutageSummary,
  outagesAffecting,
  overlayFallbackStatus,
  pushNode,
  type SheetNode,
} from "./sheet.ts";
import { brownoutbaUrlFor, isBrownoutbaUtility } from "./source-attribution.ts";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Separator } from "./ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./ui/sheet";
import { useIsMobile } from "./use-is-mobile";

export interface MapHighlight {
  level: AreaLevel;
  pcodes: Pcode[];
  focus?: boolean;
}

interface AreaOutageRow {
  id: string;
  outage: AreaOverlayOutage;
  area: string;
  schedule: string;
  endTime: string;
  purpose: string;
  status: StatusKey;
}

interface AffectedAreaRow {
  id: string;
  pcode?: Pcode;
  name: string;
  context?: string;
  whole: boolean;
  note?: string;
}

/** Short tag on an outage row; the outage view says it in full. */
const PLACED_TAG: Record<PlacedBy, string | null> = {
  rules: null,
  ai: "AI-matched",
  feeder: "Approximate · whole feeder",
};

const PLACED_NOTE: Record<PlacedBy, string | null> = {
  rules: null,
  ai: "Areas marked AI-matched were read by AI from the notice and may be wrong.",
  feeder:
    "Approximate: the notice's areas couldn't be read, so every barangay on its feeder is shown.",
};

const EMPTY_AREAS: AreaOutageRow[] = [];
const EMPTY_AFFECTED: AffectedAreaRow[] = [];

function detailOf(outage: AreaOverlayOutage, feed: OutageFeed): Outage | null {
  const arr = outage.kind === "unscheduled" ? feed.unscheduled : feed.scheduled;
  return arr.find((o) => o.id === outage.outageId) ?? null;
}

function outageRow(outage: AreaOverlayOutage, feed: OutageFeed): AreaOutageRow {
  const item = detailOf(outage, feed);
  return {
    id: `${outage.kind === "unscheduled" ? "u" : "s"}-${outage.outageId}`,
    outage,
    area: item?.area || item?.feeder || `Outage #${outage.outageId}`,
    schedule: dateTimeText(item?.startsAt),
    endTime: dateTimeText(item?.endsAt),
    purpose: item?.purpose?.trim() ?? "",
    status: item ? statusKey(item.status) : overlayFallbackStatus(outage),
  };
}

const features = tableFeatures({});
const outageHelper = createColumnHelper<typeof features, AreaOutageRow>();
const outageColumns = outageHelper.columns([
  outageHelper.accessor("area", {
    header: "Outage",
    cell: ({ row }) => {
      const timeRange =
        row.original.schedule && row.original.endTime
          ? `${row.original.schedule} – ${row.original.endTime}`
          : row.original.schedule;
      const meta = [timeRange, PLACED_TAG[row.original.outage.placedBy]]
        .filter(Boolean)
        .join(" · ");
      return (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium">
            {row.original.area}
          </span>
          {meta ? (
            <span className="break-words text-xs text-muted-foreground">
              {meta}
            </span>
          ) : null}
          {row.original.purpose ? (
            <span className="line-clamp-2 text-xs text-muted-foreground">
              {row.original.purpose}
            </span>
          ) : null}
        </div>
      );
    },
  }),
  outageHelper.accessor("status", {
    header: "",
    cell: ({ row }) => (
      <Badge variant="secondary" className={STATUS_TONE[row.original.status]}>
        {STATUS_LABEL[row.original.status]}
      </Badge>
    ),
  }),
]);

const areaHelper = createColumnHelper<typeof features, AffectedAreaRow>();
const areaColumns = areaHelper.columns([
  areaHelper.accessor("name", {
    header: "Area",
    cell: ({ row }) => {
      const area = row.original;
      return (
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{area.name}</span>
          <span className="break-words text-[11px] text-muted-foreground">
            {[area.context, area.whole ? "Whole" : "Partial", area.note]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      );
    },
  }),
]);

function ServedBy({
  feeders,
  shown,
  onShow,
}: {
  feeders: readonly FeederCoverage[];
  shown: string | null;
  onShow: (feeder: string | null) => void;
}) {
  if (feeders.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">
        Served by · tap to see everywhere it reaches
      </p>
      <div className="flex flex-wrap gap-1.5">
        {feeders.map((feeder) => {
          const on = shown === feeder.id;
          return (
            <Button
              key={feeder.id}
              type="button"
              size="xs"
              variant={on ? "default" : "outline"}
              aria-pressed={on}
              onClick={() => onShow(on ? null : feeder.id)}
              className="cursor-pointer"
            >
              <Zap aria-hidden="true" />
              {feeder.label}
            </Button>
          );
        })}
      </div>
      <p className="text-[11px] text-muted-foreground">{FEEDER_CAVEAT}</p>
    </div>
  );
}

function FeederList({
  feeders,
  shown,
  onShow,
  feedersEnabled,
}: {
  feeders: readonly FeederCoverage[];
  shown: string | null;
  onShow: (feeder: string | null) => void;
  feedersEnabled: boolean;
}) {
  if (!feedersEnabled) {
    return (
      <p className="text-sm text-muted-foreground">
        Feeder views are not available for this utility.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {feeders.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          The feeder list isn't available yet.
        </p>
      ) : (
        <ul className="flex flex-col overflow-hidden rounded-none border border-[var(--line)]">
          {feeders.map((feeder) => {
            const on = shown === feeder.id;
            const count = feeder.barangays.length;
            const placeable = feeder.pcodes.length > 0;
            return (
              <li
                key={feeder.id}
                className="border-b border-[var(--line)] last:border-0"
              >
                <button
                  type="button"
                  aria-pressed={on}
                  disabled={!placeable}
                  onClick={() => onShow(on ? null : feeder.id)}
                  className={`flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition hover:bg-[var(--surface)] disabled:cursor-default disabled:opacity-60 ${
                    on ? "bg-[var(--surface)]" : ""
                  }`}
                >
                  <Zap
                    aria-hidden="true"
                    className={`size-4 shrink-0 ${
                      on ? "text-[var(--lagoon-deep)]" : "text-muted-foreground"
                    }`}
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">
                      {feeder.label}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      {count} {count === 1 ? "barangay" : "barangays"} ·{" "}
                      {placeable
                        ? feeder.municipalities.join(", ")
                        : "not on the map"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">{FEEDER_CAVEAT}</p>
      <Link
        to="/feeders"
        className="self-start text-xs font-semibold text-[var(--lagoon-deep)] underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
      >
        Every feeder and the barangays it reaches
      </Link>
    </div>
  );
}

const SAVE_ERROR = "Couldn't save. Check that the browser allows site storage.";

export default function AreaSheet({
  nodes,
  onNodesChange,
  activeLevel,
  resolvedAreas,
  outages,
  onHighlight,
  feeders,
  shownFeeder,
  onShowFeeder,
  barangaysByCity,
}: {
  nodes: SheetNode[];
  onNodesChange: (nodes: SheetNode[]) => void;
  activeLevel: AreaLevel;
  resolvedAreas: AreaOverlayOutage[];
  outages: OutageFeed;
  onHighlight: (h: MapHighlight | null) => void;
  feeders: readonly FeederCoverage[];
  shownFeeder: string | null;
  onShowFeeder: (feeder: string | null) => void;
  barangaysByCity?: BarangaysByCity;
}) {
  const open = nodes.length > 0;
  const isMobile = useIsMobile();
  const { u } = useSearch({ from: "__root__" });
  const utility = getUtility(u);
  const feedersEnabled = utility?.capabilities.feeders !== false;
  const homePcode = useHomeAreaPcode();
  const pinned = usePinnedAreas();
  const { fitOnOutageHover, fitOnAreaHover } = useSettings();
  const top = nodes[nodes.length - 1] ?? null;
  const [failed, setFailed] = useState<string | null>(null);
  const topPcode = top?.kind === "area" ? top.pcode : null;
  const saveError = failed !== null && failed === topPcode ? SAVE_ERROR : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the shown area changes or the sheet closes
  useEffect(() => setFailed(null), [topPcode]);
  const isPinned =
    top?.kind === "area" && pinned.some((a) => a.pcode === top.pcode);

  const feed: OutageFeed = outages;
  const activeLevelRef = useRef(activeLevel);
  activeLevelRef.current = activeLevel;

  const clearHighlight = () => onHighlight(null);

  const crumbLabel = (node: SheetNode): string => {
    if (node.kind === "area") return node.labels.primary;
    if (node.kind === "feeders") return "Feeders";
    const row = resolvedAreas.find(
      (o) =>
        o.outageId === node.outageId &&
        (node.scheduled ? o.kind === "scheduled" : o.kind === "unscheduled"),
    );
    if (row)
      return detailOf(row, feed)?.feeder.trim() || `Outage #${node.outageId}`;
    return `Outage #${node.outageId}`;
  };

  const areaRows = useMemo<AreaOutageRow[]>(() => {
    if (!top || top.kind !== "area") return EMPTY_AREAS;
    const level = areaLevelOf(top.pcode);
    if (!level) return EMPTY_AREAS;
    return outagesAffecting(
      resolvedAreas,
      level,
      top.pcode,
      barangaysByCity,
    ).map((o) => outageRow(o, feed));
  }, [top, resolvedAreas, feed, barangaysByCity]);

  const outageFocus = useMemo(() => {
    if (!top || top.kind !== "outage") return null;
    return (
      resolvedAreas.find(
        (o) =>
          o.outageId === top.outageId &&
          (top.scheduled ? o.kind === "scheduled" : o.kind === "unscheduled"),
      ) ?? null
    );
  }, [top, resolvedAreas]);

  const affectedRows = useMemo<AffectedAreaRow[]>(() => {
    if (!outageFocus) return EMPTY_AFFECTED;
    return affectedAreasOf(
      outageFocus,
      activeLevel,
      benecoAreaConfig.provinceName,
      barangaysByCity,
    ).map((a, i) => ({
      id: a.pcode ?? `${a.name}-${i}`,
      pcode: a.pcode,
      name: a.name,
      context: a.context,
      whole: a.whole,
      note: areaNote(outageFocus, a),
    }));
  }, [outageFocus, activeLevel, barangaysByCity]);

  const detail = outageFocus ? detailOf(outageFocus, feed) : null;
  const status = detail ? statusKey(detail.status) : null;

  const highlightOutage = (outage: AreaOverlayOutage | null) => {
    if (!outage) return onHighlight(null);
    const pcodes = Array.from(
      affectedPcodesOf(
        outage,
        activeLevelRef.current,
        undefined,
        barangaysByCity,
      ),
    );
    onHighlight(
      pcodes.length > 0
        ? { level: activeLevelRef.current, pcodes, focus: fitOnOutageHover }
        : null,
    );
  };

  const drillOutage = (outage: AreaOverlayOutage) => {
    onNodesChange(
      pushNode(nodes, {
        kind: "outage",
        outageId: outage.outageId,
        scheduled: outage.kind === "scheduled",
      }),
    );
  };

  const drillArea = (pcode: string, name: string) => {
    onNodesChange(
      pushNode(nodes, { kind: "area", pcode, labels: { primary: name } }),
    );
  };

  const navigateTo = (index: number) =>
    onNodesChange(nodes.slice(0, index + 1));
  const back = () => {
    if (nodes.length > 1) onNodesChange(nodes.slice(0, -1));
    else onNodesChange([]);
  };

  const title =
    top?.kind === "area"
      ? top.labels.primary
      : top?.kind === "feeders"
        ? "Feeders"
        : detail?.feeder.trim() ||
          (top?.kind === "outage" ? `Outage #${top.outageId}` : "");
  const subtitle =
    top?.kind === "area"
      ? [top.labels.secondary, top.labels.tertiary].filter(Boolean).join(", ")
      : top?.kind === "feeders"
        ? "Tap one to show where it reaches"
        : dateTimeText(detail?.startsAt);

  const outageTable = useTable({
    features,
    columns: outageColumns,
    data: areaRows,
  });
  const affectedTable = useTable({
    features,
    columns: areaColumns,
    data: affectedRows,
  });

  return (
    <Sheet
      modal={isMobile}
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onNodesChange([]);
      }}
    >
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        showOverlay={false}
        onInteractOutside={(event) => {
          if (
            !isMobile &&
            event.target instanceof Element &&
            event.target.closest(".maplibregl-canvas")
          ) {
            event.preventDefault();
          }
        }}
        className={
          isMobile
            ? "h-dvh gap-0 overflow-hidden"
            : "top-[var(--header-height,4.375rem)] bottom-0 z-40 h-auto w-80 overflow-hidden lg:max-w-md"
        }
      >
        <SheetHeader className="shrink-0 border-b px-4 pb-3">
          <div className="flex items-center gap-2">
            {nodes.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Back"
                onClick={back}
                className="cursor-pointer"
              >
                <ArrowLeft />
              </Button>
            )}
            <div className="flex min-w-0 flex-col gap-0.5">
              <SheetTitle className="truncate text-base">{title}</SheetTitle>
              {subtitle && (
                <SheetDescription className="truncate text-xs">
                  {subtitle}
                </SheetDescription>
              )}
            </div>
          </div>
          {nodes.length > 1 && (
            <nav className="mt-1 flex items-center gap-1 overflow-x-auto text-[11px] text-muted-foreground">
              {nodes.map((node, i) => (
                <span
                  key={
                    node.kind === "area"
                      ? `a-${node.pcode}`
                      : node.kind === "feeders"
                        ? "feeders"
                        : `o-${node.outageId}`
                  }
                  className="flex min-w-0 items-center gap-1"
                >
                  {i > 0 && <ChevronRight className="size-3 shrink-0" />}
                  <button
                    type="button"
                    onClick={() => navigateTo(i)}
                    className={`cursor-pointer truncate transition hover:text-foreground ${
                      i === nodes.length - 1
                        ? "font-semibold text-foreground"
                        : ""
                    }`}
                  >
                    {crumbLabel(node)}
                  </button>
                </span>
              ))}
            </nav>
          )}
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {top?.kind === "feeders" ? (
            <FeederList
              feeders={feeders}
              shown={shownFeeder}
              feedersEnabled={feedersEnabled}
              onShow={(feeder) => {
                onShowFeeder(feeder);
                if (feeder && isMobile) onNodesChange([]);
              }}
            />
          ) : top?.kind === "area" ? (
            <div className="flex flex-col gap-3">
              {canBeHomeArea(top.pcode) && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant={homePcode === top.pcode ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={homePcode === top.pcode}
                    onClick={() =>
                      setFailed(
                        saveHomeArea(
                          homePcode === top.pcode
                            ? null
                            : { pcode: top.pcode, labels: top.labels },
                        )
                          ? null
                          : top.pcode,
                      )
                    }
                    className="cursor-pointer"
                  >
                    {homePcode === top.pcode ? (
                      <Check aria-hidden="true" />
                    ) : (
                      <House aria-hidden="true" />
                    )}
                    {homePcode === top.pcode
                      ? "Current area"
                      : "Set as current area"}
                  </Button>
                  <Button
                    type="button"
                    variant={isPinned ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={isPinned}
                    disabled={!isPinned && pinned.length >= MAX_PINNED_AREAS}
                    onClick={() => {
                      // "full" can't happen: the button is disabled at the cap.
                      const ok = isPinned
                        ? unpinArea(top.pcode)
                        : pinArea({
                            pcode: top.pcode,
                            labels: top.labels,
                          }) !== "failed";
                      setFailed(ok ? null : top.pcode);
                    }}
                    className="cursor-pointer"
                  >
                    {isPinned ? (
                      <Check aria-hidden="true" />
                    ) : (
                      <Pin aria-hidden="true" />
                    )}
                    {isPinned
                      ? "Pinned"
                      : pinned.length >= MAX_PINNED_AREAS
                        ? "Pin list full"
                        : "Pin this area"}
                  </Button>
                </div>
              )}
              {saveError && (
                <p role="alert" className="text-xs text-destructive">
                  {saveError}
                </p>
              )}
              {areaLevelOf(top.pcode) === "barangay" && (
                <Link
                  to="/uptime"
                  search={{ b: top.pcode }}
                  className="inline-flex items-center gap-1.5 self-start text-xs font-semibold text-[var(--lagoon-deep)] underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
                >
                  <Activity aria-hidden="true" className="size-3.5" />
                  Power history for {top.labels.primary}
                </Link>
              )}
              {feedersEnabled && areaLevelOf(top.pcode) === "barangay" && (
                <ServedBy
                  feeders={feeders.filter((f) => f.pcodes.includes(top.pcode))}
                  shown={shownFeeder}
                  onShow={(feeder) => {
                    onShowFeeder(feeder);
                    if (feeder && isMobile) onNodesChange([]);
                  }}
                />
              )}
              <p className="text-xs text-muted-foreground">
                {areaOutageSummary(
                  areaRows.map((r) => r.status),
                  updatesPausedSince(u) !== null,
                )}
                {areaRows.length > 0 &&
                  ` · ${isMobile ? "tap for details" : "hover to preview on the map"}`}
              </p>
              {utility && !areaRows.some((r) => r.status === "ongoing") && (
                <LateFeedNote
                  utilityIds={[utility.id]}
                  className="text-xs text-muted-foreground"
                />
              )}
              {areaRows.length > 0 && (
                <table
                  onMouseLeave={clearHighlight}
                  className="w-full table-fixed overflow-hidden rounded-none border border-[var(--line)]"
                >
                  <tbody>
                    {outageTable.getRowModel().rows.map((row) => {
                      const outage = row.original.outage;
                      return (
                        <tr
                          key={row.original.id}
                          onClick={() => drillOutage(outage)}
                          onMouseEnter={() => highlightOutage(outage)}
                          className="cursor-pointer border-b border-[var(--line)] transition last:border-0 hover:bg-[var(--surface)]"
                        >
                          {row.getAllCells().map((cell) => (
                            <td
                              key={cell.id}
                              className={`px-3 py-2 align-middle ${
                                cell.column.id === "status"
                                  ? "w-34 text-right"
                                  : ""
                              }`}
                            >
                              <outageTable.FlexRender cell={cell} />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : outageFocus ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">
                    {detail?.feeder.trim() || `Outage #${outageFocus.outageId}`}
                  </p>
                  {status && (
                    <Badge variant="secondary" className={STATUS_TONE[status]}>
                      {STATUS_LABEL[status]}
                    </Badge>
                  )}
                </div>
                {detail?.area && (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {detail.area}
                  </p>
                )}
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                  <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                    Start
                  </dt>
                  <dd>{dateTimeText(detail?.startsAt) || "—"}</dd>
                  <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                    End
                  </dt>
                  <dd>{dateTimeText(detail?.endsAt) || "—"}</dd>
                  {outageFocus.kind === "unscheduled" && (
                    <>
                      <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                        Status
                      </dt>
                      <dd>
                        {detail ? STATUS_LABEL[statusKey(detail.status)] : "—"}
                      </dd>
                    </>
                  )}
                  {detail && flagText(detail) && (
                    <>
                      <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                        Flagged
                      </dt>
                      <dd className="text-amber-700 dark:text-amber-300">
                        {flagText(detail)}
                      </dd>
                    </>
                  )}
                  {outageFocus.kind === "scheduled" &&
                    detail?.consumers != null && (
                      <>
                        <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                          Consumers
                        </dt>
                        <dd>{detail.consumers.toLocaleString()}</dd>
                      </>
                    )}
                  {detail?.purpose?.trim() && (
                    <>
                      <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                        {outageFocus.kind === "scheduled" ? "Purpose" : "Cause"}
                      </dt>
                      <dd>{detail.purpose.trim()}</dd>
                    </>
                  )}
                  {isBrownoutbaUtility(utility) && (
                    <>
                      <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
                        Source
                      </dt>
                      <dd>
                        <a
                          href={brownoutbaUrlFor(utility)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-[var(--lagoon-deep)] underline decoration-current/40 underline-offset-2 transition hover:text-[var(--ed-red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
                        >
                          brownoutba.com
                        </a>
                      </dd>
                    </>
                  )}
                </dl>
              </div>

              <Separator />

              {PLACED_NOTE[outageFocus.placedBy] && (
                <p className="rounded-none bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  {PLACED_NOTE[outageFocus.placedBy]}
                </p>
              )}

              <p className="text-xs text-muted-foreground">
                Affected areas ·{" "}
                {activeLevel === "barangay"
                  ? "barangay"
                  : activeLevel === "city"
                    ? "city/municipality"
                    : "province"}{" "}
                level ·{" "}
                {isMobile ? "tap to focus" : "hover to preview, click to focus"}
              </p>
              {affectedRows.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No enumerable areas at this zoom level. Switch the admin level
                  for a coarser view.
                </p>
              ) : (
                <table
                  onMouseLeave={clearHighlight}
                  className="w-full table-fixed overflow-hidden rounded-none border border-[var(--line)]"
                >
                  <tbody>
                    {affectedTable.getRowModel().rows.map((row) => {
                      const area = row.original;
                      return (
                        <tr
                          key={area.id}
                          onClick={() =>
                            area.pcode && drillArea(area.pcode, area.name)
                          }
                          onMouseEnter={() =>
                            area.pcode
                              ? onHighlight({
                                  level: activeLevel,
                                  pcodes: [area.pcode],
                                  focus: fitOnAreaHover,
                                })
                              : onHighlight(null)
                          }
                          className={`border-b border-[var(--line)] transition last:border-0 hover:bg-[var(--surface)] ${
                            area.pcode
                              ? "cursor-pointer"
                              : "cursor-default opacity-60"
                          }`}
                        >
                          {row.getAllCells().map((cell) => (
                            <td
                              key={cell.id}
                              className="px-3 py-2 align-middle"
                            >
                              <affectedTable.FlexRender cell={cell} />
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          ) : top?.kind === "outage" ? (
            <p className="text-sm text-muted-foreground">
              This outage is no longer active.
            </p>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
