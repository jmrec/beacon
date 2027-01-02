import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import type {
  CellKeyDownEvent,
  ColDef,
  GridApi,
  RowClickedEvent,
} from "ag-grid-community";
import {
  AllCommunityModule,
  enableDevValidations,
  ModuleRegistry,
  themeQuartz,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import {
  Activity,
  CalendarDays,
  CalendarX2,
  MapPin,
  Power,
  Search,
  Users,
  Zap,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { getOutageFeed } from "../outages/outage.functions";
import {
  STATUS_LABEL,
  STATUS_ORDER,
  STATUS_TONE,
  type StatusKey,
  statusKey,
} from "../outages/outage-status";
import { dateTimeText, flagText } from "../outages/outage-time";
import type { Outage, OutageFeed } from "../outages/types";
import { getUtility, updatesPausedSince } from "../outages/utilities";
import type { SheetNode } from "./sheet";
import { Badge } from "./ui/badge";
import { useIsMobile } from "./use-is-mobile";

ModuleRegistry.registerModules([AllCommunityModule]);
if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
  enableDevValidations();
}

const gridTheme = themeQuartz.withParams({
  fontFamily: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
  headerFontFamily: [
    "JetBrains Mono",
    "ui-monospace",
    "SFMono-Regular",
    "Menlo",
    "monospace",
  ],
  borderRadius: 0,
  wrapperBorderRadius: 0,
  backgroundColor: "var(--surface-strong)",
  foregroundColor: "var(--sea-ink)",
  textColor: "var(--sea-ink)",
  cellTextColor: "var(--sea-ink)",
  headerTextColor: "var(--sea-ink-soft)",
  headerBackgroundColor: "var(--surface)",
  dataBackgroundColor: "var(--surface-strong)",
  oddRowBackgroundColor: "transparent",
  borderColor: "var(--line)",
  rowBorder: { style: "solid", width: 1, color: "var(--line)" },
  accentColor: "var(--ed-navy)",
});

const defaultColDef = {
  sortable: true,
  resizable: true,
  filter: false,
};

type View = "all" | "unscheduled" | "scheduled";

function toRow(outage: Outage): OutageRow {
  const scheduled = outage.kind === "scheduled";
  const utilityId = outage.utilityId ?? "";
  return {
    id: `${utilityId}:${scheduled ? "s" : "u"}-${outage.id}`,
    outageId: outage.id,
    utilityId,
    utilityName: utilityId
      ? (getUtility(utilityId)?.shortName ?? utilityId)
      : "",
    scheduled,
    type: scheduled ? "Scheduled" : "Unscheduled",
    feeder: outage.feeder,
    area: outage.area,
    purpose: outage.purpose?.trim() ?? "",
    start: outage.startsAt ? new Date(outage.startsAt) : null,
    end: outage.endsAt ? new Date(outage.endsAt) : null,
    status: statusKey(outage.status),
    consumers: outage.consumers,
    flag: flagText(outage) ?? undefined,
  };
}

interface OutageRow {
  id: string;
  outageId: number;
  utilityId: string;
  utilityName: string;
  scheduled: boolean;
  type: "Unscheduled" | "Scheduled";
  feeder: string;
  area: string;
  purpose: string;
  start: Date | null;
  end: Date | null;
  status: StatusKey;
  consumers: number | null;
  flag?: string;
}

function outageMapSearch(row: OutageRow) {
  const node: SheetNode = {
    kind: "outage",
    outageId: row.outageId,
    scheduled: row.scheduled,
  };
  return {
    v: JSON.stringify([node]),
    scope: undefined,
    ...(row.utilityId ? { u: row.utilityId } : {}),
  };
}

function applyStatusFilter(api: GridApi, nextStatus: string) {
  const model =
    nextStatus === "all"
      ? null
      : { filterType: "text", type: "equals", filter: nextStatus };
  void api
    .setColumnFilterModel("status", model)
    .then(() => api.onFilterChanged());
}

const EMPTY_ROWS: OutageRow[] = [];

function statusTone(status: StatusKey) {
  return STATUS_TONE[status].replace("text-amber-700", "text-amber-800");
}

function TypeCell({ value }: { value?: string }) {
  const scheduled = value === "Scheduled";
  return (
    <Badge
      variant="secondary"
      className={
        scheduled
          ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
          : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
      }
    >
      {value ?? ""}
    </Badge>
  );
}

function FlagBadge({ reason }: { reason: string }) {
  return (
    <Badge
      variant="outline"
      title={reason}
      className="border-amber-500/50 text-amber-800 dark:text-amber-300"
    >
      Flagged
    </Badge>
  );
}

function StatusCell({ data }: { data?: OutageRow }) {
  if (!data) return null;
  return (
    <span className="inline-flex items-center gap-1">
      <Badge variant="secondary" className={statusTone(data.status)}>
        {STATUS_LABEL[data.status]}
      </Badge>
      {data.flag && <FlagBadge reason={data.flag} />}
    </span>
  );
}

function MapCell({ data }: { data?: OutageRow }) {
  if (!data) return null;
  return (
    <Link
      to="/map"
      search={outageMapSearch(data)}
      aria-label={`View ${data.feeder.trim() || data.area} outage on the map`}
      className="inline-flex items-center gap-1 rounded-none px-2 py-1 text-xs font-semibold text-[var(--lagoon-deep)] no-underline transition hover:bg-[var(--line)] hover:text-[var(--ed-red)] dark:hover:text-[var(--ed-red-ink)]"
    >
      <MapPin className="size-3.5" />
      Map
    </Link>
  );
}

function dateColumn(
  field: "start" | "end",
  headerName: string,
): ColDef<OutageRow> {
  return {
    field,
    headerName,
    cellDataType: "dateTime",
    width: 150,
    filter: true,
    filterParams: { buttons: ["reset"], includeTime: true },
    valueFormatter: (p) => dateTimeText(p.value),
    getQuickFilterText: (p) => dateTimeText(p.value),
  };
}

function buildColDefs(
  showFeeder: boolean,
  showUtility: boolean,
): ColDef<OutageRow>[] {
  const columns: ColDef<OutageRow>[] = [
    ...(showUtility
      ? [
          {
            field: "utilityName",
            headerName: "Utility",
            width: 110,
            filter: true,
            filterParams: { buttons: ["reset"] },
          } satisfies ColDef<OutageRow>,
        ]
      : []),
    {
      field: "type",
      headerName: "Type",
      width: 140,
      filter: true,
      filterParams: {
        buttons: ["reset"],
      },
      cellRenderer: TypeCell,
    },
  ];
  if (showFeeder) {
    columns.push({
      field: "feeder",
      headerName: "Feeder",
      flex: 1,
      filter: true,
      filterParams: {
        buttons: ["reset"],
      },
      minWidth: 120,
      valueFormatter: (p) => p.value?.trim() || "—",
    });
  }
  columns.push(
    {
      field: "area",
      headerName: "Area",
      flex: 2,
      filter: true,
      filterParams: { buttons: ["reset"] },
      minWidth: 200,
    },
    {
      field: "purpose",
      headerName: "Cause / Purpose",
      flex: 1.5,
      filter: true,
      filterParams: { buttons: ["reset"] },
      minWidth: 180,
    },
    dateColumn("start", "Start"),
    dateColumn("end", "End"),
    {
      field: "status",
      headerName: "Status",
      width: 180,
      minWidth: 170,
      filter: true,
      filterParams: {
        buttons: ["reset"],
      },
      cellRenderer: StatusCell,
    },
    {
      field: "consumers",
      headerName: "Consumers",
      width: 120,
      filter: true,
      filterParams: {
        buttons: ["reset"],
      },
      valueFormatter: (p) => (p.value ? Number(p.value).toLocaleString() : ""),
    },
    {
      colId: "map",
      headerName: "",
      width: 110,
      sortable: false,
      resizable: false,
      cellRenderer: MapCell,
    },
  );
  return columns;
}

export default function OutageList() {
  const { from, to, range, u } = useSearch({ from: "__root__" });
  const utility = getUtility(u);
  const capabilities = utility?.capabilities;
  const utilityName = utility?.shortName;
  const unscheduledEnabled = capabilities?.unscheduled !== false;
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [view, setView] = useState<View>("all");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>("all");
  const [resultCount, setResultCount] = useState(0);

  const gridApiRef = useRef<GridApi | null>(null);

  const { data, isLoading, isError } = useQuery<OutageFeed>({
    queryKey: ["beneco", from, to, range, u],
    queryFn: () => getOutageFeed({ data: { from, to, range, utilityId: u } }),
  });

  const rows = useMemo<OutageRow[]>(() => {
    if (!data) return EMPTY_ROWS;
    return [...data.unscheduled.map(toRow), ...data.scheduled.map(toRow)];
  }, [data]);

  const columnDefs = useMemo(
    () =>
      buildColDefs(
        rows.some((r) => r.feeder.trim() !== ""),
        !u,
      ),
    [rows, u],
  );

  const statusOptions = useMemo(
    () =>
      STATUS_ORDER.filter(
        (k) =>
          rows.some((r) => r.status === k) &&
          (unscheduledEnabled || k !== "restored"),
      ),
    [rows, unscheduledEnabled],
  );

  const activeView =
    !unscheduledEnabled && view === "unscheduled" ? "all" : view;

  useEffect(() => {
    if (!unscheduledEnabled && view === "unscheduled") setView("all");
  }, [unscheduledEnabled, view]);

  useEffect(() => {
    if (status !== "all" && !statusOptions.includes(status as StatusKey)) {
      setStatus("all");
    }
  }, [status, statusOptions]);

  const viewRows = useMemo(() => {
    if (activeView === "scheduled")
      return rows.filter((r) => r.type === "Scheduled");
    if (activeView === "unscheduled")
      return rows.filter((r) => r.type === "Unscheduled");
    return rows;
  }, [rows, activeView]);

  const matchesFilters = useMemo(() => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (r: OutageRow) => {
      if (status !== "all" && r.status !== status) return false;
      if (tokens.length === 0) return true;
      const hay = [
        r.utilityName,
        r.type,
        r.feeder,
        r.area,
        r.purpose,
        dateTimeText(r.start),
        dateTimeText(r.end),
        r.status,
        r.consumers ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => hay.includes(t));
    };
  }, [search, status]);

  const mirror = useMemo(
    () => ({
      all: rows.filter(matchesFilters).length,
      unscheduled: rows.filter(
        (r) => r.type === "Unscheduled" && matchesFilters(r),
      ).length,
      scheduled: rows.filter((r) => r.type === "Scheduled" && matchesFilters(r))
        .length,
    }),
    [rows, matchesFilters],
  );

  const mobileRows = useMemo(
    () => viewRows.filter(matchesFilters),
    [viewRows, matchesFilters],
  );

  useEffect(() => {
    const api = gridApiRef.current;
    if (!api) return;
    applyStatusFilter(api, status);
  }, [status]);

  useEffect(() => {
    if (isMobile) gridApiRef.current = null;
  }, [isMobile]);

  const allCount = !isMobile && view === "all" ? resultCount : mirror.all;
  const unscheduledCount =
    !isMobile && view === "unscheduled" ? resultCount : mirror.unscheduled;
  const scheduledCount =
    !isMobile && view === "scheduled" ? resultCount : mirror.scheduled;

  const openOutageOnMap = (row: OutageRow) => {
    void navigate({ to: "/map", search: outageMapSearch(row) });
  };

  const handleRowClicked = (event: RowClickedEvent<OutageRow>) => {
    if (!event.data) return;
    const target = event.event?.target;
    if (target instanceof Element && target.closest("a, button")) return;
    openOutageOnMap(event.data);
  };

  const handleCellKeyDown = (event: CellKeyDownEvent<OutageRow>) => {
    if (!event.data) return;
    const keyEvent = event.event as KeyboardEvent | undefined;
    if (keyEvent?.key !== "Enter") return;
    const target = keyEvent.target;
    if (target instanceof Element && target.closest("a, button")) return;
    keyEvent.preventDefault();
    openOutageOnMap(event.data);
  };

  return (
    <>
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap flex flex-col gap-1 px-4 py-7 sm:py-10">
          <h1 className="display-title text-3xl font-bold tracking-[-0.02em] text-[var(--sea-ink)]">
            Outages
          </h1>
          <p className="text-sm text-[var(--sea-ink-soft)]">
            Power interruptions reported by{" "}
            {utilityName ?? "all tracked utilities"}.
          </p>
        </div>
      </section>

      <div className="flex flex-col gap-6 py-8 sm:gap-8 sm:py-10">
        {isLoading && (
          <p className="page-wrap px-4 text-sm text-[var(--sea-ink-soft)]">
            Loading outages…
          </p>
        )}
        {isError && (
          <p className="page-wrap px-4 text-sm text-rose-600 dark:text-rose-400">
            Failed to load outages. Please try again later.
          </p>
        )}

        {!isLoading && !isError && data && (
          <>
            <div className="page-wrap px-4">
              <Overview
                data={data}
                showUnscheduled={unscheduledEnabled}
                showOngoing={updatesPausedSince(u) === null}
              />
            </div>
            <div className="flex flex-col gap-4">
              <div className="page-wrap flex flex-wrap items-center justify-between gap-3 px-4">
                <ViewTabs
                  view={activeView}
                  onChange={setView}
                  allCount={allCount}
                  unscheduledCount={unscheduledCount}
                  scheduledCount={scheduledCount}
                  showUnscheduled={unscheduledEnabled}
                />
                <div className="relative min-w-55 flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--sea-ink-soft)]" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Try: Feeder 3, Baguio, or scheduled"
                    aria-label="Search outages"
                    className="w-full rounded-none border border-[var(--input)] bg-[var(--surface-strong)] py-2 pl-9 pr-3 text-sm text-[var(--sea-ink)] outline-none transition placeholder:text-[var(--sea-ink-soft)] focus:border-[var(--lagoon)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </div>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  aria-label="Filter by status"
                  className="rounded-none border border-[var(--input)] bg-[var(--surface-strong)] px-3 py-2 text-sm font-medium text-[var(--sea-ink)] outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="all">All statuses</option>
                  {statusOptions.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </div>
              {viewRows.length === 0 ? (
                <div className="page-wrap px-4">
                  <EmptyNote text="No outages in this view." />
                </div>
              ) : isMobile ? (
                mobileRows.length === 0 ? (
                  <div className="page-wrap px-4">
                    <EmptyNote text="No outages match your filters." />
                  </div>
                ) : (
                  <div className="page-wrap px-4">
                    <MobileOutageCards rows={mobileRows} showUtility={!u} />
                  </div>
                )
              ) : (
                <div className="mx-auto w-full max-w-screen-2xl px-4">
                  <GridShell>
                    <AgGridReact
                      theme={gridTheme}
                      rowData={viewRows}
                      columnDefs={columnDefs}
                      defaultColDef={defaultColDef}
                      quickFilterText={search}
                      rowClass="cursor-pointer"
                      onRowClicked={handleRowClicked}
                      onCellKeyDown={handleCellKeyDown}
                      onGridReady={(params) => {
                        gridApiRef.current = params.api;
                        if (status !== "all") {
                          applyStatusFilter(params.api, status);
                        }
                        setResultCount(params.api.getDisplayedRowCount());
                      }}
                      onModelUpdated={(event) =>
                        setResultCount(event.api.getDisplayedRowCount())
                      }
                      getRowId={(params) => String(params.data.id)}
                    />
                  </GridShell>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function MobileOutageCards({
  rows,
  showUtility,
}: {
  rows: OutageRow[];
  showUtility: boolean;
}) {
  return (
    <ul className="flex flex-col divide-y divide-[var(--line)] rounded-none border border-[var(--line)] bg-[var(--surface-strong)]">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-col gap-2 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {showUtility && row.utilityName && (
                <Badge variant="outline">{row.utilityName}</Badge>
              )}
              <TypeCell value={row.type} />
              <Badge variant="secondary" className={statusTone(row.status)}>
                {STATUS_LABEL[row.status]}
              </Badge>
              {row.flag && <FlagBadge reason={row.flag} />}
            </div>
            <Link
              to="/map"
              search={outageMapSearch(row)}
              aria-label={`View ${row.feeder.trim() || row.area} outage on the map`}
              className="inline-flex items-center gap-1 rounded-none px-2 py-1 text-xs font-semibold text-[var(--lagoon-deep)] no-underline transition hover:bg-[var(--line)] hover:text-[var(--ed-red)] dark:hover:text-[var(--ed-red-ink)]"
            >
              <MapPin className="size-3.5" aria-hidden="true" />
              Map
            </Link>
          </div>
          <div className="flex flex-col gap-0.5">
            {row.feeder.trim() && (
              <span className="text-sm font-semibold text-[var(--sea-ink)]">
                {row.feeder}
              </span>
            )}
            <span className="break-words text-sm text-[var(--sea-ink)]">
              {row.area}
            </span>
            {row.purpose && (
              <span className="break-words text-xs text-[var(--sea-ink-soft)]">
                {row.purpose}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[var(--sea-ink-soft)]">
            {row.start && <span>Start: {dateTimeText(row.start)}</span>}
            {row.end && <span>End: {dateTimeText(row.end)}</span>}
            {row.consumers != null && (
              <span>{row.consumers.toLocaleString()} consumers</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function ViewTabs({
  view,
  onChange,
  allCount,
  unscheduledCount,
  scheduledCount,
  showUnscheduled,
}: {
  view: View;
  onChange: (view: View) => void;
  allCount: number;
  unscheduledCount: number;
  scheduledCount: number;
  showUnscheduled: boolean;
}) {
  const tabs: { key: View; label: string; count: number }[] = [
    { key: "all", label: "All", count: allCount },
    ...(showUnscheduled
      ? [
          {
            key: "unscheduled" as const,
            label: "Unscheduled",
            count: unscheduledCount,
          },
        ]
      : []),
    { key: "scheduled", label: "Scheduled", count: scheduledCount },
  ];
  return (
    <div className="inline-flex max-w-full overflow-x-auto rounded-none border border-[var(--line)] bg-[var(--surface)] p-0.5">
      {tabs.map((tab) => {
        const active = view === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            onClick={() => onChange(tab.key)}
            aria-pressed={active}
            className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-none px-2.5 py-1.5 text-xs font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-(--lagoon-deep) sm:gap-2 sm:px-3 sm:text-sm ${
              active
                ? "bg-(--sea-ink) text-(--bg-base)"
                : "text-(--sea-ink-soft) hover:text-(--sea-ink)"
            }`}
          >
            {tab.label}
            <span
              className={`rounded-none px-1.5 font-mono text-[10px] font-medium tabular-nums ${
                active
                  ? "bg-(--bg-base)/20 text-(--bg-base)"
                  : "bg-(--line) text-(--sea-ink-soft)"
              }`}
            >
              {tab.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function GridShell({ children }: { children: ReactNode }) {
  return (
    <div
      className="outage-grid overflow-hidden rounded-none"
      style={{ height: 480 }}
    >
      {children}
    </div>
  );
}

function EmptyNote({ text }: { text: string }) {
  return (
    <p className="rounded-none border border-dashed border-[var(--line)] px-3 py-6 text-center text-sm text-[var(--sea-ink-soft)]">
      {text}
    </p>
  );
}

function Overview({
  data,
  showUnscheduled,
  showOngoing,
}: {
  data: OutageFeed;
  showUnscheduled: boolean;
  showOngoing: boolean;
}) {
  const total = data.unscheduled.length + data.scheduled.length;
  const ongoing = [...data.unscheduled, ...data.scheduled].filter(
    (o) => o.status.state === "ongoing",
  ).length;
  const cancelled = data.scheduled.filter(
    (o) => o.status.state === "cancelled",
  ).length;
  const consumers = data.scheduled.reduce(
    (sum, o) => sum + (o.consumers ?? 0),
    0,
  );

  const stats: {
    label: string;
    value: string;
    icon: typeof Power;
    iconClass: string;
  }[] = [
    {
      label: "Total",
      value: String(total),
      icon: Power,
      iconClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    },
    ...(showUnscheduled
      ? [
          {
            label: "Unscheduled",
            value: String(data.unscheduled.length),
            icon: Zap,
            iconClass: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
          },
        ]
      : []),
    ...(showOngoing
      ? [
          {
            label: "Ongoing",
            value: String(ongoing),
            icon: Activity,
            iconClass: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
          },
        ]
      : []),
    {
      label: "Scheduled",
      value: String(data.scheduled.length),
      icon: CalendarDays,
      iconClass: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    },
    {
      label: "Cancelled",
      value: String(cancelled),
      icon: CalendarX2,
      iconClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
    },
    {
      label: "Consumers affected",
      value: consumers.toLocaleString(),
      icon: Users,
      iconClass: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-6">
      {stats.map((stat) => {
        const Icon = stat.icon;
        return (
          <div
            key={stat.label}
            className="rounded-none border border-[var(--line)] bg-[var(--surface-strong)] p-2.5 sm:p-3"
          >
            <div className="flex items-center gap-2">
              <span
                className={`flex size-7 items-center justify-center rounded-none ${stat.iconClass}`}
              >
                <Icon className="size-4" />
              </span>
              <span className="font-mono text-[10px] font-medium tracking-[0.14em] text-[var(--sea-ink-soft)] uppercase">
                {stat.label}
              </span>
            </div>
            <p className="mt-2 font-display text-2xl font-bold tracking-[-0.02em] text-[var(--sea-ink)]">
              {stat.value}
            </p>
          </div>
        );
      })}
    </div>
  );
}
