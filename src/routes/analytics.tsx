import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { cn } from "cn";
import { Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { z } from "zod";
import AnalyticsMap, {
  type AnalyticsView,
} from "#/components/AnalyticsMap.tsx";
import {
  busiestDay,
  dayLabel,
  groupCauses,
  hourFromPayload,
  hourLabel,
  hoursLabel,
  peakHour,
  plural,
} from "#/components/analytics-view.ts";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "#/components/ui/chart.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import type { AreaStat, OutageAnalytics } from "#/outages/analytics.ts";
import {
  ANALYTICS_WINDOWS,
  type AnalyticsWindow,
} from "#/outages/analytics-window.ts";
import {
  getOutageAnalytics,
  listUptimeBarangays,
} from "#/outages/outage.functions.ts";
import { dateTimeText } from "#/outages/outage-time.ts";
import { durationLabel, feederLabel } from "#/outages/uptime-format.ts";
import {
  getUtility,
  outageRecordOf,
  updatesPausedSince,
} from "#/outages/utilities.ts";

const DEFAULT_WINDOW: AnalyticsWindow = "30d";
const WINDOW_LABEL: Record<AnalyticsWindow, string> = {
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
};

const searchSchema = z.object({
  w: z.enum(ANALYTICS_WINDOWS).optional().catch(undefined),
  v: z.enum(["barangay", "city", "heat"]).optional().catch(undefined),
});

export const Route = createFileRoute("/analytics")({
  validateSearch: searchSchema,
  head: () => ({ meta: [{ title: "Outage analytics · Beacon" }] }),
  component: AnalyticsPage,
});

const hoursToMs = (hours: number) => hours * 3_600_000;

function AnalyticsPage() {
  const { w, v } = Route.useSearch();
  const { u } = useSearch({ from: "__root__" });
  const window = w ?? DEFAULT_WINDOW;
  const view: AnalyticsView = v ?? "barangay";
  const navigate = useNavigate({ from: Route.fullPath });
  const utilityName = getUtility(u)?.shortName;

  const analytics = useQuery({
    queryKey: ["analytics", window, u],
    queryFn: () => getOutageAnalytics({ data: { window, utilityId: u } }),
    placeholderData: keepPreviousData,
    staleTime: 60 * 1000,
  });
  const barangays = useQuery({
    queryKey: ["uptime-barangays", u],
    queryFn: () => listUptimeBarangays({ data: { utilityId: u } }),
    enabled: !!u,
    staleTime: 60 * 60 * 1000,
  });

  const setWindow = (next: AnalyticsWindow) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        w: next === DEFAULT_WINDOW ? undefined : next,
      }),
    });
  const setView = (next: AnalyticsView) =>
    void navigate({
      search: (prev) => ({
        ...prev,
        v: next === "barangay" ? undefined : next,
      }),
    });

  const data = analytics.data;
  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-4 py-7 sm:py-10">
          <div className="flex max-w-[60ch] flex-col gap-3">
            <h1 className="display-title text-4xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance sm:text-5xl">
              Outage analytics
            </h1>
            <p className="text-(--sea-ink-soft)">
              {utilityName ? (
                <>
                  Where and when power went out, counted from the notices{" "}
                  {utilityName} posts. Beacon is not run by {utilityName}, and
                  these figures are not official.
                </>
              ) : (
                <>
                  When power went out, counted from the notices Beacon could
                  collect for all tracked utilities. Beacon is not run by any
                  utility, and these figures are not official.
                </>
              )}
            </p>
          </div>
          <fieldset className="flex rounded-none border border-(--line) bg-(--surface-strong) p-0.5">
            <legend className="sr-only">Time window</legend>
            {ANALYTICS_WINDOWS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={option === window}
                onClick={() => setWindow(option)}
                className={cn(
                  "cursor-pointer rounded-none px-3 py-1.5 text-sm font-semibold outline-none transition focus-visible:ring-2 focus-visible:ring-(--lagoon-deep)",
                  option === window
                    ? "bg-(--sea-ink) text-(--bg-base)"
                    : "text-(--sea-ink-soft) hover:text-(--sea-ink)",
                )}
              >
                {WINDOW_LABEL[option]}
              </button>
            ))}
          </fieldset>
        </div>
      </section>
      <div className="page-wrap flex flex-col gap-8 px-4 py-10 sm:py-14">
        {analytics.isError && !data ? (
          <div className="flex flex-col items-start gap-3 rounded-none border border-(--line) p-5">
            <p className="font-semibold text-(--sea-ink)">
              Analytics couldn't be loaded.
            </p>
            <p className="text-sm text-(--sea-ink-soft)">
              Check your connection, then try again.
            </p>
            <button
              type="button"
              onClick={() => void analytics.refetch()}
              className="cursor-pointer rounded-none border border-(--line) bg-(--surface-strong) px-3 py-1.5 text-sm font-semibold text-(--sea-ink) transition hover:bg-(--link-bg-hover)"
            >
              Try again
            </button>
          </div>
        ) : !data ? (
          <AnalyticsSkeleton />
        ) : (
          <div
            className={cn(
              "flex flex-col gap-10 transition-opacity",
              analytics.isFetching && "opacity-70",
            )}
            aria-busy={analytics.isFetching}
          >
            <Coverage data={data} utilityId={u || undefined} />
            <Kpis data={data} paused={updatesPausedSince(u) !== null} />
            {/* Places are only comparable within one utility: each source
                reports a different share of its outages. */}
            {u && (
              <AnalyticsMap
                data={data}
                view={view}
                onViewChange={setView}
                updating={analytics.isFetching}
                utilityId={u}
              />
            )}
            <div className="grid gap-6 lg:grid-cols-2">
              <DailyOutages data={data} />
              <DailyHours data={data} />
              <HourOfDay data={data} />
              <TopCauses
                data={data}
                utilityName={utilityName ?? "each utility"}
              />
              {u && <TopFeeders data={data} utilityName={utilityName ?? u} />}
            </div>
            {u && <WorstHit data={data} names={barangays.data} />}
            <p className="max-w-[65ch] text-sm text-(--sea-ink-soft)">
              Counting rules: an outage is counted once, on the day and hour it
              started, and only when it started inside the window. Its downtime
              hours are cut to the window. Cancelled notices are not counted.
              Days and hours are Asia/Manila time.{" "}
              <Link
                to="/uptime"
                className="font-semibold text-(--lagoon-deep) underline-offset-4 hover:underline"
              >
                Look up one barangay's power history
              </Link>
            </p>
          </div>
        )}
      </div>
    </main>
  );
}

function Coverage({
  data,
  utilityId,
}: {
  data: OutageAnalytics;
  utilityId?: string;
}) {
  const { coverage, totals } = data;
  const notes: string[] = [];
  if (!utilityId) {
    notes.push(
      "Most utilities' outages are only partly reported, so a utility with more outages here may just be better tracked. Choose a utility to see where its outages were.",
    );
  } else if (outageRecordOf(utilityId) === "partial") {
    notes.push(
      `Beacon only sees some of ${getUtility(utilityId)?.shortName ?? "this utility"}'s outages. These figures count what was reported, and others may be missing.`,
    );
  }
  if (coverage.partial) {
    notes.push(
      coverage.since
        ? `Beacon has only recorded since ${dateTimeText(coverage.since)}, so these figures understate this window.`
        : "Beacon hasn't recorded anything yet, so there is nothing to show.",
    );
  }
  if (coverage.gapCount > 0) {
    notes.push(
      `Beacon's polling had ${plural(coverage.gapCount, "gap")} totalling about ${hoursLabel(coverage.gapHours)}. Outages in those gaps may be missing.`,
    );
  }
  if (totals.unplaced > 0) {
    notes.push(
      `${plural(totals.unplaced, "outage")} couldn't be placed on any barangay or municipality, so they are counted in the totals but not by place.`,
    );
  }
  if (notes.length === 0) return null;
  return (
    <div
      role="note"
      className="flex gap-3 rounded-none border border-amber-600/40 bg-amber-500/10 p-4 text-sm text-(--sea-ink)"
    >
      <TriangleAlert
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
      />
      <div className="flex flex-col gap-1">
        <p className="font-semibold">Read these figures with care</p>
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-none border border-(--line) bg-(--surface) p-4">
      <dt className="font-mono text-[10px] font-medium tracking-[0.14em] text-(--sea-ink-soft) uppercase">
        {label}
      </dt>
      <dd className="flex flex-col gap-1">
        <span className="text-3xl font-bold tabular-nums tracking-[-0.02em] text-(--sea-ink)">
          {value}
        </span>
        {note && <span className="text-xs text-(--sea-ink-soft)">{note}</span>}
      </dd>
    </div>
  );
}

function Kpis({ data, paused }: { data: OutageAnalytics; paused: boolean }) {
  const t = data.totals;
  const duration = (hours: number | null) =>
    hours === null ? "None" : durationLabel(hoursToMs(hours));
  return (
    <dl className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
      <Kpi
        label="Outages"
        value={t.outages.toLocaleString("en-US")}
        note={`${t.unscheduled} unscheduled · ${t.scheduled} scheduled`}
      />
      <Kpi
        label="Downtime"
        value={hoursLabel(t.downtimeHours)}
        note="Added up per outage, so outages at the same time both count"
      />
      <Kpi
        label="Customer-hours without power"
        value={Math.round(t.customerOutageHours).toLocaleString("en-US")}
        note={`Upper bound. Notices rarely give customer counts; only ${t.outagesWithConsumers} of ${t.outages} outages do, mostly scheduled ones`}
      />
      <Kpi
        label="Typical unscheduled outage"
        value={duration(t.medianUnscheduledHours)}
        note="Median length"
      />
      <Kpi
        label="Longer unscheduled outages"
        value={duration(t.p90UnscheduledHours)}
        note="9 in 10 were shorter than this"
      />
      <Kpi
        label="Ongoing now"
        value={paused ? "Unknown" : t.ongoing.toLocaleString("en-US")}
        note={paused ? "Updates paused" : "Scheduled and unscheduled"}
      />
    </dl>
  );
}

function ChartCard({
  title,
  summary,
  children,
}: {
  title: string;
  summary: string;
  children: ReactNode;
}) {
  return (
    <figure className="flex min-w-0 flex-col gap-3 rounded-none border border-(--line) bg-(--surface) p-4">
      <figcaption className="flex flex-col gap-1">
        <h2 className="text-base font-semibold text-(--sea-ink)">{title}</h2>
        <span className="text-sm text-(--sea-ink-soft)">{summary}</span>
      </figcaption>
      {children}
    </figure>
  );
}

const countConfig = {
  unscheduled: {
    label: "Unscheduled",
    theme: { light: "#c2362b", dark: "#e8685b" },
  },
  scheduled: {
    label: "Scheduled",
    theme: { light: "#2b62b8", dark: "#6a9be0" },
  },
} satisfies ChartConfig;

const hoursConfig = {
  downtimeHours: {
    label: "Downtime hours",
    theme: { light: "#0b4fd9", dark: "#5b94ff" },
  },
} satisfies ChartConfig;

const hourConfig = {
  starts: {
    label: "Outages started",
    theme: { light: "#c2362b", dark: "#e8685b" },
  },
} satisfies ChartConfig;

const AXIS = { fontSize: 12 } as const;
const CHART = "aspect-auto h-56 w-full";

function DailyOutages({ data }: { data: OutageAnalytics }) {
  const busiest = busiestDay(data.daily);
  return (
    <ChartCard
      title="Outages per day"
      summary={
        busiest
          ? `Busiest day: ${dayLabel(busiest.date)}, with ${plural(busiest.unscheduled + busiest.scheduled, "outage")}.`
          : "No outages started in this window."
      }
    >
      <ChartContainer config={countConfig} className={CHART}>
        <BarChart data={data.daily} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={dayLabel}
            tick={AXIS}
            tickLine={false}
            minTickGap={24}
          />
          <YAxis
            allowDecimals={false}
            tick={AXIS}
            tickLine={false}
            axisLine={false}
            width={28}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(label) => dayLabel(String(label))}
              />
            }
          />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar
            dataKey="unscheduled"
            stackId="a"
            fill="var(--color-unscheduled)"
          />
          <Bar dataKey="scheduled" stackId="a" fill="var(--color-scheduled)" />
        </BarChart>
      </ChartContainer>
    </ChartCard>
  );
}

function DailyHours({ data }: { data: OutageAnalytics }) {
  const busiest = data.daily.reduce<(typeof data.daily)[number] | null>(
    (best, d) => (d.downtimeHours > (best?.downtimeHours ?? 0) ? d : best),
    null,
  );
  return (
    <ChartCard
      title="Downtime hours per day"
      summary={
        busiest
          ? `Most downtime: ${dayLabel(busiest.date)}, ${hoursLabel(busiest.downtimeHours)}. Outages at the same time are added together.`
          : "No downtime in this window."
      }
    >
      <ChartContainer config={hoursConfig} className={CHART}>
        <BarChart data={data.daily} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={dayLabel}
            tick={AXIS}
            tickLine={false}
            minTickGap={24}
          />
          <YAxis tick={AXIS} tickLine={false} axisLine={false} width={36} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(label) => dayLabel(String(label))}
                formatter={(value) => hoursLabel(Number(value))}
              />
            }
          />
          <Bar dataKey="downtimeHours" fill="var(--color-downtimeHours)" />
        </BarChart>
      </ChartContainer>
    </ChartCard>
  );
}

function HourOfDay({ data }: { data: OutageAnalytics }) {
  const rows = data.hourOfDay.map((starts, hour) => ({ hour, starts }));
  const peak = peakHour(data.hourOfDay);
  return (
    <ChartCard
      title="When unscheduled outages start"
      summary={
        peak === null
          ? "No unscheduled outages started in this window."
          : `Most start around ${hourLabel(peak)} (${plural(data.hourOfDay[peak] ?? 0, "outage")}). Hours are Manila time.`
      }
    >
      <ChartContainer config={hourConfig} className={CHART}>
        <BarChart data={rows} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="hour"
            tickFormatter={hourLabel}
            tick={AXIS}
            tickLine={false}
            interval={2}
          />
          <YAxis
            allowDecimals={false}
            tick={AXIS}
            tickLine={false}
            axisLine={false}
            width={28}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) =>
                  hourLabel(hourFromPayload(payload))
                }
              />
            }
          />
          <Bar dataKey="starts" fill="var(--color-starts)" />
        </BarChart>
      </ChartContainer>
    </ChartCard>
  );
}

type BarRow = {
  label: string;
  value: number;
  detail: string;
  wordings?: { text: string; outages: number }[];
};

function BarList({
  rows,
  max,
  quiet,
  utilityName,
}: {
  rows: BarRow[];
  max: number;
  quiet?: boolean;
  utilityName: string;
}) {
  return (
    <ol className="flex flex-col gap-2.5">
      {rows.map((row) => (
        <li key={row.label} className="flex flex-col gap-1 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span
              className={cn(
                "min-w-0 [overflow-wrap:anywhere]",
                quiet ? "text-(--sea-ink-soft)" : "text-(--sea-ink)",
              )}
            >
              {row.label}
            </span>
            <span className="shrink-0 tabular-nums text-(--sea-ink-soft)">
              {row.detail}
            </span>
          </div>
          <div aria-hidden="true" className="h-2 rounded-none bg-(--line)">
            <div
              className={cn(
                "h-full rounded-none",
                quiet ? "bg-(--sea-ink-soft)" : "bg-(--lagoon-deep)",
              )}
              style={{ width: `${max ? (row.value / max) * 100 : 0}%` }}
            />
          </div>
          {row.wordings && row.wordings.length > 0 && (
            <details className="text-(--sea-ink-soft)">
              <summary className="w-fit cursor-pointer rounded-none py-1 text-xs underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--lagoon-deep)">
                {utilityName}'s wording ({row.wordings.length})
              </summary>
              <ul className="mt-1 flex flex-col gap-1 border-l-2 border-(--line) pl-3 text-xs">
                {row.wordings.map((w) => (
                  <li
                    key={w.text}
                    className="flex justify-between gap-3 [overflow-wrap:anywhere]"
                  >
                    <q className="min-w-0">{w.text}</q>
                    <span className="shrink-0 tabular-nums">
                      {plural(w.outages, "outage")}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

function RankedBars({
  title,
  summary,
  rows,
  empty,
  utilityName,
}: {
  title: string;
  summary: string;
  rows: BarRow[];
  empty: string;
  utilityName: string;
}) {
  const max = Math.max(...rows.map((r) => r.value), 0);
  return (
    <ChartCard title={title} summary={rows.length ? summary : empty}>
      {rows.length > 0 && (
        <BarList rows={rows} max={max} utilityName={utilityName} />
      )}
    </ChartCard>
  );
}

function TopCauses({
  data,
  utilityName,
}: {
  data: OutageAnalytics;
  utilityName: string;
}) {
  const { faults, work, unsorted } = groupCauses(data.byCause);
  const toRow = (c: OutageAnalytics["byCause"][number]): BarRow => ({
    label: c.label,
    value: c.outages,
    detail: `${plural(c.outages, "outage")} · ${hoursLabel(c.downtimeHours)}`,
    wordings: c.wordings,
  });
  // One scale across sections so bars stay comparable.
  const max = Math.max(...data.byCause.map((c) => c.outages), 0);
  const heading = "text-sm font-semibold text-(--sea-ink)";
  return (
    <ChartCard
      title="Causes of unscheduled outages"
      summary={
        data.byCause.length === 0
          ? "No unscheduled outages started in this window."
          : faults.length + work.length === 0
            ? `Shown in ${utilityName}'s own wording, most frequent first.`
            : `Grouped into categories from ${utilityName}'s own wording, most frequent first. Open a cause to see the original wording.`
      }
    >
      {faults.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 id="causes-faults" className={heading}>
            Faults
          </h3>
          <BarList
            rows={faults.map(toRow)}
            max={max}
            utilityName={utilityName}
          />
        </div>
      )}
      {work.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 id="causes-work" className={heading}>
            Work posted as unscheduled
          </h3>
          <BarList rows={work.map(toRow)} max={max} utilityName={utilityName} />
        </div>
      )}
      {unsorted.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-(--line) pt-3">
          <h3 id="causes-unsorted" className={heading}>
            Not yet sorted
          </h3>
          <p className="text-xs text-(--sea-ink-soft)">
            Shown in {utilityName}'s own wording; not grouped into a category
            yet.
          </p>
          <BarList
            rows={unsorted.map(toRow)}
            max={max}
            quiet
            utilityName={utilityName}
          />
        </div>
      )}
    </ChartCard>
  );
}

function TopFeeders({
  data,
  utilityName,
}: {
  data: OutageAnalytics;
  utilityName: string;
}) {
  return (
    <RankedBars
      utilityName={utilityName}
      title="Feeders with the most downtime"
      summary="Overlapping outages on one feeder are counted once. Outages are those that started in the window; a feeder can show 0 outages and still have hours carried in from before."
      empty="No outages were linked to a feeder in this window."
      rows={data.byFeeder.map((f) => ({
        label: feederLabel(f.feeder),
        value: f.downtimeHours,
        detail: `${hoursLabel(f.downtimeHours)} · ${plural(f.outages, "outage")}`,
      }))}
    />
  );
}

function WorstHit({
  data,
  names,
}: {
  data: OutageAnalytics;
  names: { pcode?: string; name: string; municipality: string }[] | undefined;
}) {
  const nameOf = (stat: AreaStat) => {
    const found = names?.find((b) => b.pcode === stat.pcode);
    return found
      ? { name: found.name, place: found.municipality }
      : { name: stat.pcode, place: "" };
  };
  const rows = data.barangays.slice(0, 15);
  return (
    <section aria-labelledby="worst-hit" className="flex flex-col gap-3">
      <h2 id="worst-hit" className="text-lg font-semibold text-(--sea-ink)">
        Barangays with the most downtime
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-(--sea-ink-soft)">
          No outage could be placed on a barangay in this window.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-none border border-(--line)">
          <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
            <caption className="sr-only">
              Barangays ranked by hours without power in this window
            </caption>
            <thead className="bg-(--surface) text-(--sea-ink-soft)">
              <tr>
                <th
                  scope="col"
                  className="px-3 py-2 font-mono text-[10px] font-medium tracking-[0.14em] uppercase"
                >
                  Barangay
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 text-right font-mono text-[10px] font-medium tracking-[0.14em] uppercase"
                >
                  Outages
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 text-right font-mono text-[10px] font-medium tracking-[0.14em] uppercase"
                >
                  Without power
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 text-right font-mono text-[10px] font-medium tracking-[0.14em] uppercase"
                >
                  Customers named (up to)
                </th>
                <th
                  scope="col"
                  className="px-3 py-2 font-mono text-[10px] font-medium tracking-[0.14em] uppercase"
                >
                  Reach
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-(--line)">
              {rows.map((stat, i) => {
                const { name, place } = nameOf(stat);
                return (
                  <tr key={stat.pcode}>
                    <th
                      scope="row"
                      className="px-3 py-2 font-semibold text-(--sea-ink)"
                    >
                      <span className="tabular-nums text-(--sea-ink-soft)">
                        {i + 1}.{" "}
                      </span>
                      {name}
                      {place && (
                        <span className="font-normal text-(--sea-ink-soft)">
                          {" "}
                          · {place}
                        </span>
                      )}
                    </th>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {stat.outages}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {hoursLabel(stat.downtimeHours)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {stat.consumersAffected > 0
                        ? stat.consumersAffected.toLocaleString("en-US")
                        : "Not given"}
                    </td>
                    <td className="px-3 py-2">
                      {stat.partial ? (
                        <span className="inline-flex items-center gap-1 rounded-none bg-amber-500/15 px-1.5 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                          <Info aria-hidden="true" className="size-3" />
                          Partial
                        </span>
                      ) : (
                        <span className="text-xs text-(--sea-ink-soft)">
                          Whole barangay named
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="max-w-[65ch] text-sm text-(--sea-ink-soft)">
        Hours merge overlapping notices, so they don't add up to the total
        above. A customer count belongs to a notice's whole area and isn't split
        between its barangays. "Partial" means no notice named the whole
        barangay, so only parts of it may have lost power.
      </p>
    </section>
  );
}

function AnalyticsSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true">
      <span className="sr-only">Loading analytics…</span>
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-[26rem] sm:h-[34rem]" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-72" />
        <Skeleton className="h-72" />
      </div>
    </div>
  );
}
