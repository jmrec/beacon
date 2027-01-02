import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { MapPin, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { provinceNameFor } from "#/components/benguet-map.ts";
import {
  isAreaForUtility,
  servingUtilityIds,
  useHomeArea,
} from "#/components/home-area.ts";
import { areaLevelOf } from "#/components/sheet.ts";
import UptimeStrip from "#/components/UptimeStrip.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { useUtilityGeo } from "#/components/use-utility-geo.ts";
import { normalizeLegacyPcode } from "#/lib/psgc.ts";
import {
  getBarangayUptime,
  listUptimeBarangays,
} from "#/outages/outage.functions.ts";
import type {
  BarangayNotice,
  BarangayPlanned,
  BarangayUptime,
  NoticeReach,
  UptimeBarangay,
  UptimeWindow,
} from "#/outages/uptime.ts";
import {
  durationLabel,
  feederLabel,
  PARTIAL_RECORD_NOTE,
  reportedOutagesLabel,
  uptimeLabel,
} from "#/outages/uptime-format.ts";
import {
  allUpdatesPaused,
  getUtility,
  type UtilityCapabilities,
} from "#/outages/utilities.ts";

const WINDOWS: { value: UptimeWindow; label: string; span: string }[] = [
  { value: "24h", label: "24 hours", span: "1 hour" },
  { value: "7d", label: "7 days", span: "6 hours" },
  { value: "30d", label: "30 days", span: "1 day" },
  { value: "90d", label: "90 days", span: "1 day" },
];
const DEFAULT_WINDOW: UptimeWindow = "7d";

const searchSchema = z.object({
  b: z
    .union([
      z.string(),
      z.number().transform((n) => String(Math.trunc(n)).padStart(10, "0")),
    ])
    .optional()
    .transform((v) => normalizeLegacyPcode(v))
    .catch(undefined),
  w: z.enum(["24h", "7d", "30d", "90d"]).optional().catch(undefined),
});

export const Route = createFileRoute("/uptime")({
  validateSearch: searchSchema,
  head: () => ({ meta: [{ title: "Power history · Beacon" }] }),
  component: UptimePage,
});

const fold = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

function findBarangays(
  barangays: readonly UptimeBarangay[],
  query: string,
): UptimeBarangay[] {
  const q = fold(query);
  if (!q) return [];
  const scored = barangays.flatMap((b) => {
    const names = [fold(b.name), fold(b.benecoName)];
    const place = fold(b.municipality);
    if (names.some((n) => n.startsWith(q))) return [{ b, rank: 0 }];
    if (names.some((n) => n.includes(q))) return [{ b, rank: 1 }];
    if (`${names[0]} ${place}`.includes(q)) return [{ b, rank: 2 }];
    if (place.startsWith(q)) return [{ b, rank: 3 }];
    return [];
  });
  return scored
    .sort((x, y) => x.rank - y.rank)
    .slice(0, 8)
    .map((s) => s.b);
}

function UptimePage() {
  const { b, w } = Route.useSearch();
  const { u } = useSearch({ from: "__root__" });
  const window = w ?? DEFAULT_WINDOW;
  const navigate = useNavigate({ from: Route.fullPath });
  const utility = getUtility(u);
  const utilityName = utility?.shortName;
  const { data: geo } = useUtilityGeo(u);

  const barangays = useQuery({
    queryKey: ["uptime-barangays", u],
    queryFn: () => listUptimeBarangays({ data: { utilityId: u } }),
    staleTime: 60 * 60 * 1000,
  });
  const history = useQuery({
    queryKey: ["uptime", b, window, u],
    queryFn: () =>
      b
        ? getBarangayUptime({ data: { window, pcode: b, utilityId: u } })
        : null,
    enabled: !!b,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === b && previousQuery?.queryKey[3] === u
        ? previous
        : undefined,
  });

  const home = useHomeArea();
  const homeArea = home && (!u || isAreaForUtility(home, u)) ? home : null;
  const homeBarangay =
    homeArea && areaLevelOf(homeArea.pcode) === "barangay" ? homeArea : null;
  useEffect(() => {
    if (!b && homeBarangay) {
      void navigate({
        search: (prev) => ({ ...prev, b: homeBarangay.pcode }),
        replace: true,
      });
    }
  }, [b, homeBarangay, navigate]);

  const select = (barangay: UptimeBarangay) =>
    void navigate({ search: (prev) => ({ ...prev, b: barangay.pcode }) });
  const setWindow = (next: UptimeWindow) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        w: next === DEFAULT_WINDOW ? undefined : next,
      }),
    });

  const failed = barangays.isError || history.isError;
  const retry = () => {
    if (barangays.isError) void barangays.refetch();
    if (history.isError) void history.refetch();
  };

  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-3">
            <h1 className="display-title text-4xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance sm:text-5xl">
              Power history
            </h1>
            <p className="max-w-[60ch] text-(--sea-ink-soft)">
              {utilityName
                ? `Outages reported in a barangay, from ${utilityName}'s notices.`
                : "Outages reported in a barangay, from the notices of the utility that serves it."}
            </p>
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="flex max-w-3xl flex-col gap-8">
          <BarangaySearch
            barangays={barangays.data ?? []}
            disabled={!barangays.data}
            onSelect={select}
            hasSelection={!!history.data}
            suggest={
              homeArea && !homeBarangay ? homeArea.labels.primary : undefined
            }
            utilityName={utilityName}
          />

          {homeBarangay && b && b !== homeBarangay.pcode && (
            <button
              type="button"
              onClick={() =>
                void navigate({
                  search: (prev) => ({ ...prev, b: homeBarangay.pcode }),
                })
              }
              className="-mt-4 inline-flex cursor-pointer items-center gap-1.5 self-start text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
            >
              <MapPin aria-hidden="true" className="size-4" />
              Back to current area, {homeBarangay.labels.primary}
            </button>
          )}

          {failed && !history.data ? (
            <div className="flex flex-col items-start gap-3 rounded-none border border-(--line) p-5">
              <p className="font-semibold text-(--sea-ink)">
                Power history couldn't be loaded.
              </p>
              <p className="text-sm text-(--sea-ink-soft)">
                Check your connection, then try again.
              </p>
              <button
                type="button"
                onClick={retry}
                className="cursor-pointer rounded-none border border-(--line) bg-(--surface-strong) px-3 py-1.5 text-sm font-semibold text-(--sea-ink) transition hover:bg-(--link-bg-hover)"
              >
                Try again
              </button>
            </div>
          ) : b && history.isPending ? (
            <HistorySkeleton />
          ) : b && history.data === null ? (
            <p className="text-(--sea-ink-soft)">
              That barangay isn't in {utilityName ?? "any tracked utility"}'s
              service list. Search for it by name above.
            </p>
          ) : history.data ? (
            <BarangayHistory
              report={history.data}
              window={window}
              onWindowChange={setWindow}
              updating={history.isFetching}
              utilityId={u || undefined}
              utilityName={utilityName}
              capabilities={utility?.capabilities}
              provinceNames={geo?.provinceNames}
            />
          ) : null}
        </div>
      </div>
    </main>
  );
}

function BarangaySearch({
  barangays,
  disabled,
  hasSelection,
  onSelect,
  suggest,
  utilityName,
}: {
  barangays: readonly UptimeBarangay[];
  disabled: boolean;
  hasSelection: boolean;
  onSelect: (barangay: UptimeBarangay) => void;
  suggest?: string;
  utilityName?: string;
}) {
  const id = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (suggest && !hasSelection) setQuery(suggest);
  }, [suggest, hasSelection]);
  const matches = useMemo(
    () => findBarangays(barangays, query),
    [barangays, query],
  );
  const open = query.trim().length > 0;

  const choose = (barangay: UptimeBarangay | undefined) => {
    if (!barangay) return;
    onSelect(barangay);
    setQuery("");
  };

  const focusResult = (index: number) =>
    listRef.current
      ?.querySelectorAll<HTMLButtonElement>("button")
      [index]?.focus();

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-semibold text-(--sea-ink)">
        {hasSelection ? "Look up another barangay" : "Find your barangay"}
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-(--sea-ink-soft)"
        />
        <input
          id={id}
          type="search"
          autoComplete="off"
          aria-describedby={`${id}-hint`}
          disabled={disabled}
          value={query}
          placeholder={
            disabled ? "Loading barangays…" : "Try: Poblacion or Baguio"
          }
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              choose(matches[0]);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              focusResult(0);
            } else if (e.key === "Escape") {
              setQuery("");
            }
          }}
          className="h-11 w-full rounded-none border border-(--input) bg-(--surface-strong) pl-9 pr-3 text-base text-(--sea-ink) caret-(--lagoon-deep) outline-none transition placeholder:text-(--sea-ink-soft)/80 focus-visible:border-(--lagoon-deep) focus-visible:ring-2 focus-visible:ring-(--lagoon)/40 disabled:cursor-wait disabled:opacity-60"
        />
      </div>
      <p id={`${id}-hint`} className="sr-only">
        Results appear below as you type. Press Enter for the first one.
      </p>
      {open && (
        <div aria-live="polite">
          {matches.length === 0 ? (
            <p className="px-1 py-2 text-sm text-(--sea-ink-soft)">
              {utilityName
                ? `No barangay in ${utilityName}'s service area matches "${query.trim()}".`
                : `No tracked utility service area has a barangay matching "${query.trim()}".`}
            </p>
          ) : (
            <ul
              ref={listRef}
              aria-label="Matching barangays"
              className="flex flex-col rounded-none border border-(--line) bg-(--surface-strong) p-1"
            >
              {matches.map((barangay, i) => (
                <li key={barangay.id}>
                  <button
                    type="button"
                    onClick={() => choose(barangay)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        focusResult(i + 1);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        if (i === 0) document.getElementById(id)?.focus();
                        else focusResult(i - 1);
                      }
                    }}
                    className="flex w-full cursor-pointer items-baseline justify-between gap-3 rounded-none px-3 py-2.5 text-left text-sm outline-none transition hover:bg-(--lagoon)/12 focus-visible:bg-(--lagoon)/15 focus-visible:ring-2 focus-visible:ring-(--lagoon)/50"
                  >
                    <span className="font-semibold text-(--sea-ink)">
                      {barangay.name}
                      {barangay.benecoName !== barangay.name && (
                        <span className="font-normal text-(--sea-ink-soft)">
                          {" "}
                          · {barangay.benecoName}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs text-(--sea-ink-soft)">
                      {barangay.municipality}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function mapLink(
  barangay: UptimeBarangay,
  provinceNames?: Record<string, string>,
) {
  const place = [
    barangay.municipality,
    provinceNameFor(barangay.pcode, provinceNames),
  ]
    .filter(Boolean)
    .join(", ");
  return JSON.stringify([
    {
      kind: "area",
      pcode: barangay.pcode,
      labels: {
        primary: barangay.name,
        secondary: place,
      },
    },
  ]);
}

function BarangayHistory({
  report,
  window,
  onWindowChange,
  updating,
  utilityId,
  utilityName,
  capabilities,
  provinceNames,
}: {
  report: BarangayUptime;
  window: UptimeWindow;
  onWindowChange: (next: UptimeWindow) => void;
  updating: boolean;
  utilityId?: string;
  utilityName?: string;
  capabilities?: UtilityCapabilities;
  provinceNames?: Record<string, string>;
}) {
  const { barangay } = report;
  const mapUtilityId = utilityId ?? servingUtilityIds(barangay.pcode ?? "")[0];
  const partial = report.outageRecord === "partial";
  const sourceUtility = getUtility(mapUtilityId ?? "");
  const sourceName = sourceUtility?.shortName ?? "this utility";
  const span = WINDOWS.find((x) => x.value === window)?.span ?? "";
  const first = report.bars[0]?.start;
  const startedLate =
    report.coverageStart !== null &&
    report.coverageStart.getTime() > report.from.getTime();

  return (
    <section
      aria-labelledby="barangay-heading"
      className={`flex flex-col gap-6 transition-opacity ${updating ? "opacity-70" : ""}`}
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-(--line) pb-5">
        <div className="flex min-w-0 flex-col gap-1">
          <h2
            id="barangay-heading"
            className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
          >
            {barangay.name}
          </h2>
          <p className="text-(--sea-ink-soft)">
            {barangay.municipality}
            {barangay.feeders.length > 0 && capabilities?.feeders !== false && (
              <>
                {" "}
                · served by{" "}
                {new Intl.ListFormat("en", {
                  style: "long",
                  type: "conjunction",
                }).format(barangay.feeders.map(feederLabel))}
              </>
            )}
          </p>
        </div>
        {barangay.pcode && (
          <Link
            to="/map"
            search={{
              v: mapLink(barangay, provinceNames),
              ...(mapUtilityId ? { u: mapUtilityId } : {}),
            }}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
          >
            <MapPin aria-hidden="true" className="size-4" />
            Show on map
          </Link>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex rounded-none border border-(--line) bg-(--surface) p-0.5">
          <legend className="sr-only">Time window</legend>
          {WINDOWS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={option.value === window}
              onClick={() => onWindowChange(option.value)}
              className={`cursor-pointer rounded-none px-3 py-1.5 text-sm font-semibold transition ${
                option.value === window
                  ? "bg-(--sea-ink) text-(--bg-base)"
                  : "text-(--sea-ink-soft) hover:text-(--sea-ink)"
              }`}
            >
              {option.label}
            </button>
          ))}
        </fieldset>
        {!partial && <Legend />}
      </div>

      {partial ? (
        <PartialRecord report={report} />
      ) : (
        <>
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-4">
              <p className="text-sm text-(--sea-ink-soft)">
                {report.outages === 0
                  ? "No outages named this barangay"
                  : `${report.outages} ${report.outages === 1 ? "outage" : "outages"} · ${durationLabel(report.downtimeMs)} without power`}
                {report.possibleOutages > 0 && (
                  <span className="block">
                    {report.possibleOutages} possible{" "}
                    {report.possibleOutages === 1 ? "outage" : "outages"}, not
                    counted
                  </span>
                )}
              </p>
              <p className="shrink-0 text-right">
                <span className="block text-3xl font-bold tabular-nums tracking-[-0.02em] text-(--sea-ink)">
                  {uptimeLabel(report.uptimePct)}
                </span>
                <span className="text-xs text-(--sea-ink-soft)">
                  {report.uptimePct === null
                    ? "nothing recorded"
                    : "with power"}
                </span>
              </p>
            </div>
            <UptimeStrip
              bars={report.bars}
              label={`${barangay.name}, one bar per ${span}`}
            />
            <div className="-mt-1 flex justify-between text-xs tabular-nums text-(--sea-ink-soft)">
              <span>{first ? shortDate.format(first) : ""}</span>
              <span>Now · one bar per {span}</span>
            </div>
          </div>

          <div className="flex max-w-[65ch] flex-col gap-1.5 text-sm text-(--sea-ink-soft)">
            <p>
              Based on {sourceName}'s outage notices, not meter readings. An
              outage counts when a notice names {barangay.name}. Notices on its
              feeders that don't say clearly which areas were hit show as
              possible outages and are left out of the percentage. Notices that
              name only other places aren't shown.
            </p>
            {startedLate && report.coverageStart && (
              <p>
                Beacon started keeping records on{" "}
                {longDate.format(report.coverageStart)}. Earlier time shows as
                no data and isn't counted.
              </p>
            )}
          </div>
        </>
      )}

      <Notices notices={report.notices} showUtility={!utilityName} />
      <ComingUp
        planned={report.planned}
        utilityName={utilityName}
        showUtility={!utilityName}
        paused={allUpdatesPaused(
          utilityId ? [utilityId] : servingUtilityIds(barangay.pcode ?? ""),
        )}
      />
    </section>
  );
}

/** Shown instead of a percentage and bars when the source misses outages. */
function PartialRecord({ report }: { report: BarangayUptime }) {
  return (
    <div className="flex max-w-[65ch] flex-col gap-1.5 text-sm text-(--sea-ink-soft)">
      <p>
        <span className="block text-2xl font-bold tracking-[-0.02em] text-(--sea-ink)">
          {reportedOutagesLabel(report.outages)}
        </span>
        {PARTIAL_RECORD_NOTE}
      </p>
      {report.possibleOutages > 0 && (
        <p>
          {report.possibleOutages} more possible{" "}
          {report.possibleOutages === 1 ? "outage" : "outages"}, where the
          notice didn't say clearly which areas were hit.
        </p>
      )}
      <p>
        Beacon doesn't receive every outage that happens here. No report doesn't
        mean the power stayed on, so Beacon doesn't show an uptime percentage.
      </p>
    </div>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-(--sea-ink-soft)">
      <li className="flex items-center gap-1.5">
        <span className="h-2.5 w-2 rounded-none bg-(--palm)/70" />
        Power on
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3.5 w-2 rounded-none bg-red-600 dark:bg-red-500" />
        Outage
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-3 w-2 rounded-none bg-[repeating-linear-gradient(135deg,rgb(217_119_6/0.85)_0_2px,rgb(217_119_6/0.3)_2px_4px)] dark:bg-[repeating-linear-gradient(135deg,rgb(251_191_36/0.85)_0_2px,rgb(251_191_36/0.3)_2px_4px)]" />
        Possible outage
      </li>
      <li className="flex items-center gap-1.5">
        <span className="h-2.5 w-2 rounded-none border border-dashed border-(--sea-ink-soft)/60" />
        No data
      </li>
    </ul>
  );
}

function ReachTag({ reach }: { reach: NoticeReach }) {
  const named = reach.kind === "named";
  const text = named
    ? reach.scope.kind === "whole"
      ? "Names the whole barangay"
      : "Names part of the barangay"
    : "Areas unclear";
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-none px-1.5 py-0.5 text-xs font-semibold ${
        named
          ? "bg-red-600/12 text-red-800 dark:bg-red-500/15 dark:text-red-300"
          : "bg-amber-500/15 text-amber-800 dark:text-amber-300"
      }`}
    >
      {text}
    </span>
  );
}

function noticeWhen(notice: BarangayNotice): string {
  if (!notice.startsAt) return "";
  const start = dateTime.format(notice.startsAt);
  if (notice.unconfirmed) return `${start} · end not confirmed`;
  if (!notice.endsAt) {
    return notice.kind === "unscheduled" ? `${start} · ongoing` : start;
  }
  return `${start} – ${dateTime.format(notice.endsAt)}`;
}

function Notices({
  notices,
  showUtility,
}: {
  notices: BarangayNotice[];
  showUtility: boolean;
}) {
  if (notices.length === 0) return null;
  return (
    <div className="flex flex-col gap-3 pt-2">
      <h3 className="text-lg font-semibold text-(--sea-ink)">
        Notices in this window
      </h3>
      <ul className="flex flex-col divide-y divide-(--line) border-y border-(--line)">
        {notices.map((n) => (
          <li
            key={`${n.utilityId ?? ""}:${n.kind}:${n.id}`}
            className="flex flex-col gap-1.5 py-3 text-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold tabular-nums text-(--sea-ink)">
                {noticeWhen(n)}
              </p>
              <ReachTag reach={n.reach} />
            </div>
            <p className="text-(--sea-ink)">{n.area}</p>
            <p className="text-(--sea-ink-soft)">
              {showUtility && n.utilityId
                ? `${getUtility(n.utilityId)?.shortName ?? n.utilityId} · `
                : ""}
              {n.feeder ? feederLabel(n.feeder) : n.feederRaw}
              {n.kind === "scheduled" ? " · planned" : ""}
              {n.reason ? ` · ${n.reason}` : ""}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

const dateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const shortDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "short",
  day: "numeric",
  hour: "numeric",
});
const longDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const plannedDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const plannedTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  hour: "numeric",
  minute: "2-digit",
});

function ComingUp({
  planned,
  utilityName,
  showUtility,
  paused,
}: {
  planned: BarangayPlanned[];
  utilityName?: string;
  showUtility: boolean;
  paused: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 pt-2">
      <h3 className="text-lg font-semibold text-(--sea-ink)">
        Planned outages, next 14 days
      </h3>
      {planned.length === 0 ? (
        <p className="text-sm text-(--sea-ink-soft)">
          {paused
            ? "Updates are paused, so new planned outages won't show here."
            : utilityName
              ? `${utilityName} hasn't announced any planned outages here.`
              : "No tracked utility has announced any planned outages here."}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {planned.map((p) => (
            <li
              key={`${p.utilityId ?? ""}:${p.id}`}
              className="grid gap-x-4 gap-y-1 rounded-none border border-(--line) bg-(--surface) p-4 sm:grid-cols-[9rem_1fr]"
            >
              <p className="font-semibold tabular-nums text-(--sea-ink)">
                {plannedDay.format(p.startsAt)}
                <span className="block text-sm font-normal text-(--sea-ink-soft)">
                  {plannedTime.format(p.startsAt)}
                  {p.endsAt ? `–${plannedTime.format(p.endsAt)}` : ""}
                </span>
              </p>
              <div className="flex min-w-0 flex-col items-start gap-1 text-sm">
                <ReachTag reach={p.reach} />
                <p className="text-(--sea-ink)">{p.area}</p>
                <p className="text-(--sea-ink-soft)">
                  {showUtility && p.utilityId
                    ? `${getUtility(p.utilityId)?.shortName ?? p.utilityId} · `
                    : ""}
                  {p.feeder ? feederLabel(p.feeder) : p.feederRaw}
                  {p.reason ? ` · ${p.reason}` : ""}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HistorySkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Loading power history…</span>
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-8 w-80" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-9 w-full" />
      </div>
    </div>
  );
}
