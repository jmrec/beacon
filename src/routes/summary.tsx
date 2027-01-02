import { useQueries, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useHydrated,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowRight, CircleCheck, MapPin, Zap, ZapOff } from "lucide-react";
import { useMemo, useState } from "react";
import HomeAreaDialog from "#/components/HomeAreaDialog.tsx";
import {
  areaUtilityIds,
  type HomeArea,
  preferredUtilityForArea,
  saveHomeArea,
  useHomeArea,
} from "#/components/home-area.ts";
import LateFeedNote from "#/components/LateFeedNote.tsx";
import { PausedNote } from "#/components/PausedNote.tsx";
import PinnedAreas from "#/components/PinnedAreas.tsx";
import type { SheetNode } from "#/components/sheet.ts";
import { areaLevelOf } from "#/components/sheet.ts";
import {
  type AreaOutageWithUtility,
  areaStatus,
  areaSubline,
  combineAreaStatus,
  leastReliable,
  pickUptimeReport,
  summaryWindow,
  WINDOW_TEXT,
} from "#/components/summary.ts";
import UptimeStrip from "#/components/UptimeStrip.tsx";
import { Alert, AlertDescription } from "#/components/ui/alert.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import {
  getBarangayUptime,
  getOutageFeed,
  getOutageOverlay,
  getUptime,
  getUtilityGeo,
} from "#/outages/outage.functions.ts";
import { dateTimeText } from "#/outages/outage-time.ts";
import type { Outage, OutageFeed } from "#/outages/types.ts";
import type { BarangayUptime, UptimeWindow } from "#/outages/uptime.ts";
import {
  feederLabel,
  PARTIAL_RECORD_NOTE,
  reportedOutagesLabel,
  uptimeLabel,
  WITH_POWER_TEXT,
} from "#/outages/uptime-format.ts";
import { allUpdatesPaused, getUtility } from "#/outages/utilities.ts";

export const Route = createFileRoute("/summary")({
  head: () => ({ meta: [{ title: "Summary · Beacon" }] }),
  component: SummaryPage,
});

const LINK =
  "inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-(--ed-red) hover:underline";

function SummaryPage() {
  const { from, to, range } = Route.useSearch();
  const { u } = useSearch({ from: "__root__" });
  const window = summaryWindow({ from, to, range });

  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-5">
            <HomeSection window={window} utilityId={u} />
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="flex max-w-3xl flex-col gap-10">
          <PinnedAreas window={window} />
          <ReliabilitySection window={window} utilityId={u} />
        </div>
      </div>
    </main>
  );
}

function HomeSection({
  window,
  utilityId,
}: {
  window: UptimeWindow;
  utilityId?: string;
}) {
  const hydrated = useHydrated();
  const home = useHomeArea();
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);

  if (!hydrated) return <HomeSkeleton />;

  return (
    <section aria-labelledby="home-heading" className="flex flex-col gap-6">
      {home ? (
        <HomeStatus home={home} window={window} selectedUtilityId={utilityId} />
      ) : (
        <div className="flex flex-col items-start gap-4">
          <h2
            id="home-heading"
            className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
          >
            Is your current area affected?
          </h2>
          <p className="max-w-[60ch] text-(--sea-ink-soft)">
            Set your current area to see whether it has an outage, its recent
            power history, and its next planned outage.
          </p>
          <Button onClick={() => setChoosing(true)}>
            <MapPin aria-hidden="true" />
            Set current area
          </Button>
        </div>
      )}
      <HomeAreaDialog
        open={choosing}
        onChoose={(area) => {
          saveHomeArea(area);
          const preferred = preferredUtilityForArea(area, utilityId);
          if (preferred && preferred !== utilityId) {
            void navigate({
              to: ".",
              search: (prev) => ({ ...prev, u: preferred }),
            });
          }
          setChoosing(false);
        }}
        onSkip={() => setChoosing(false)}
      />
    </section>
  );
}

function HomeSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-4">
      <Skeleton className="h-9 w-3/4" />
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-8 w-full" />
    </div>
  );
}

function areaLink(home: HomeArea): string {
  const node: SheetNode = {
    kind: "area",
    pcode: home.pcode,
    labels: home.labels,
  };
  return JSON.stringify([node]);
}

function outageLink({ outage }: AreaOutageWithUtility): string {
  const node: SheetNode = {
    kind: "outage",
    outageId: outage.outageId,
    scheduled: outage.kind === "scheduled",
  };
  return JSON.stringify([node]);
}

function detailOf(
  { outage }: AreaOutageWithUtility,
  feed: OutageFeed | undefined,
) {
  const list =
    outage.kind === "scheduled" ? feed?.scheduled : feed?.unscheduled;
  return list?.find((o) => o.id === outage.outageId) ?? null;
}

function HomeStatus({
  home,
  window,
  selectedUtilityId,
}: {
  home: HomeArea;
  window: UptimeWindow;
  selectedUtilityId?: string;
}) {
  const utilityIds = useMemo(() => areaUtilityIds(home), [home]);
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
  const isBarangay = areaLevelOf(home.pcode) === "barangay";
  const historyResults = useQueries({
    queries: utilityIds.map((id) => ({
      queryKey: ["barangay-uptime", window, home.pcode, id],
      queryFn: () =>
        getBarangayUptime({
          data: { window, pcode: home.pcode, utilityId: id },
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
            home.pcode,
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
  const failedOverlays = overlayResults.filter((r) => r.isError);
  const scheduledOnly =
    utilityIds.length > 0 &&
    utilityIds.every(
      (id) => getUtility(id)?.capabilities.unscheduled === false,
    );

  const outageUtilityIds = new Set(
    (combined.ongoing.length > 0 ? combined.ongoing : combined.restored).map(
      (item) => item.utilityId,
    ),
  );
  const feedResults = useQueries({
    queries: utilityIds.map((id) => ({
      queryKey: ["beneco", "today", id],
      queryFn: () =>
        getOutageFeed({ data: { period: "today", utilityId: id } }),
      enabled: outageUtilityIds.has(id),
    })),
  });
  const feeds: Record<string, OutageFeed | undefined> = {};
  utilityIds.forEach((id, i) => {
    feeds[id] = feedResults[i]?.data;
  });

  const history = pickUptimeReport(historyResults);
  const historyReport = history?.report ?? null;
  const historyPending =
    utilityIds.length > 0 &&
    historyReport == null &&
    historyResults.some((r) => r.isPending);
  const uptimeUtilityId =
    (history ? utilityIds[history.index] : undefined) ??
    preferredUtilityForArea(home, selectedUtilityId);

  const name = home.labels.primary;
  const ongoing = combined.ongoing.length > 0;
  const paused = allUpdatesPaused(utilityIds);
  const heading = ongoing
    ? `Outage in ${name} now`
    : pending
      ? null
      : failed
        ? name
        : paused
          ? `Current status unknown in ${name}`
          : scheduledOnly
            ? `No scheduled outage in ${name} right now`
            : `No outage reported in ${name} right now`;
  const showIcon = ongoing || (!pending && !failed && !paused);
  const preferred = preferredUtilityForArea(home, selectedUtilityId);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {showIcon && <StatusIcon ongoing={ongoing} />}
          <div className="flex min-w-0 flex-col gap-1">
            {heading ? (
              <h2
                id="home-heading"
                className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
              >
                {heading}
              </h2>
            ) : (
              <Skeleton className="h-9 w-72" />
            )}
            <p className="text-(--sea-ink-soft)">
              {areaSubline(home.labels, home.pcode)}
            </p>
          </div>
        </div>
        <Link
          to="/map"
          search={{
            v: areaLink(home),
            ...(preferred ? { u: preferred } : {}),
          }}
          className={cn(LINK, "ml-auto")}
        >
          <MapPin aria-hidden="true" className="size-4" />
          Show on map
        </Link>
      </div>

      {failedOverlays.length > 0 && (
        <Alert variant="destructive">
          <AlertDescription>
            <p>Couldn't load current outages.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void Promise.all(failedOverlays.map((r) => r.refetch()))
              }
              className="cursor-pointer"
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {utilityIds.length === 0 && (
        <p className="text-sm text-(--sea-ink-soft)">
          Status unavailable for this area.
        </p>
      )}

      <PausedNote
        utilityIds={utilityIds}
        className="max-w-[60ch] text-sm text-(--sea-ink-soft)"
      />

      {!ongoing && !pending && !failed && (
        <LateFeedNote
          utilityIds={utilityIds}
          className="max-w-[60ch] text-sm text-(--sea-ink-soft)"
        />
      )}

      {combined.ongoing.length > 0 && (
        <OutageRows
          items={combined.ongoing}
          feeds={feeds}
          name={name}
          describe={(o) => {
            const start = `Off ${dateTimeText(o?.startsAt) || "—"}`;
            const end = dateTimeText(o?.endsAt);
            return end ? `${start} · expected back ${end}` : start;
          }}
        />
      )}
      {combined.ongoing.length === 0 && combined.restored.length > 0 && (
        <OutageRows
          items={combined.restored}
          feeds={feeds}
          name={name}
          restored
          describe={(o) =>
            o?.endsAt ? `Restored ${dateTimeText(o.endsAt)}` : "Restored"
          }
        />
      )}

      {isBarangay ? (
        <HomeHistory
          report={historyReport}
          pending={historyPending}
          name={name}
          pcode={home.pcode}
          window={window}
          utilityId={uptimeUtilityId}
          paused={paused}
        />
      ) : (
        <p className="max-w-[60ch] text-sm text-(--sea-ink-soft)">
          Power history is kept per barangay. Set a barangay as your current
          area from the header to see it here.
        </p>
      )}
    </>
  );
}

function StatusIcon({ ongoing }: { ongoing: boolean }) {
  const Icon = ongoing ? ZapOff : Zap;
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        "mt-1.5 size-7 shrink-0",
        ongoing ? "text-destructive" : "text-(--lagoon-deep)",
      )}
    />
  );
}

function OutageRows({
  items,
  feeds,
  name,
  restored = false,
  describe,
}: {
  items: AreaOutageWithUtility[];
  feeds: Record<string, OutageFeed | undefined>;
  name: string;
  restored?: boolean;
  describe: (outage: Outage | null) => string;
}) {
  return (
    <ul className="flex flex-col divide-y divide-(--line) rounded-none border border-(--line) bg-(--surface-strong)">
      {items.map((item) => {
        const detail = detailOf(item, feeds[item.utilityId]);
        const purpose = detail?.purpose?.trim() ?? "";
        return (
          <li
            key={`${item.utilityId}:${item.outage.key}`}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              {restored ? (
                <CircleCheck
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-(--palm)"
                />
              ) : (
                <ZapOff
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-destructive"
                />
              )}
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold text-(--sea-ink)">
                  {detail ? feederLabel(detail.feeder) : "Outage"}
                  {item.outage.kind === "scheduled" && (
                    <span className="font-normal text-(--sea-ink-soft)">
                      {" "}
                      · planned
                    </span>
                  )}
                </span>
                <span className="text-xs tabular-nums text-(--sea-ink-soft)">
                  {describe(detail)}
                  {item.partial && ` · may cover only part of ${name}`}
                </span>
                {purpose && (
                  <span className="line-clamp-2 text-xs text-(--sea-ink-soft)">
                    {purpose}
                  </span>
                )}
              </div>
            </div>
            <Link
              to="/map"
              search={{ v: outageLink(item), u: item.utilityId }}
              className={cn(LINK, "ml-auto")}
            >
              Map
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function HomeHistory({
  report,
  pending,
  name,
  pcode,
  window,
  utilityId,
  paused,
}: {
  report: BarangayUptime | null;
  pending: boolean;
  name: string;
  pcode: string;
  window: UptimeWindow;
  utilityId?: string;
  paused: boolean;
}) {
  const text = WINDOW_TEXT[window as "24h" | "7d"];
  if (pending) return <Skeleton className="h-16 w-full" />;
  if (!report) {
    return (
      <p className="text-sm text-(--sea-ink-soft)">
        No power history for {name} yet.
      </p>
    );
  }
  const next = report.planned[0];
  const partial = report.outageRecord === "partial";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-(--sea-ink)">
          <span className="text-2xl font-bold tabular-nums tracking-[-0.02em]">
            {partial
              ? reportedOutagesLabel(report.outages)
              : uptimeLabel(report.uptimePct)}
          </span>{" "}
          <span className="text-sm text-(--sea-ink-soft)">
            {partial
              ? "in the "
              : report.uptimePct === null
                ? ""
                : `${WITH_POWER_TEXT} · `}
            {text.label}
            {partial ? `. ${PARTIAL_RECORD_NOTE}` : ""}
          </span>
        </p>
        <Link
          to="/uptime"
          search={{
            b: pcode,
            w: window,
            ...(utilityId ? { u: utilityId } : {}),
          }}
          className={cn(LINK, "ml-auto")}
        >
          Power history
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      </div>
      {!partial && (
        <UptimeStrip
          bars={report.bars}
          label={`${name}, one bar per ${text.span}`}
        />
      )}
      <p className="text-sm text-(--sea-ink-soft)">
        {next ? (
          <>
            Next planned outage
            {next.reach.kind === "unclear" ? " that may reach it" : ""}:{" "}
            <span className="font-semibold tabular-nums text-(--sea-ink)">
              {dateTimeText(next.startsAt)}
              {next.endsAt ? ` – ${dateTimeText(next.endsAt)}` : ""}
            </span>
          </>
        ) : paused ? (
          "New planned outages won't show here while updates are paused."
        ) : (
          "No planned outages posted for the next two weeks."
        )}
      </p>
    </div>
  );
}

function ReliabilitySection({
  window,
  utilityId,
}: {
  window: UptimeWindow;
  utilityId?: string;
}) {
  const text = WINDOW_TEXT[window as "24h" | "7d"];
  const capabilities = utilityId
    ? getUtility(utilityId)?.capabilities
    : undefined;
  const feedersEnabled = capabilities?.feeders === true;
  const report = useQuery({
    queryKey: ["uptime", window, utilityId ?? "all"],
    queryFn: () =>
      getUptime({
        data: { window, ...(utilityId ? { utilityId } : {}) },
      }),
    enabled: feedersEnabled,
  });
  const ranked = report.data ? leastReliable(report.data.feeders) : [];
  if (!feedersEnabled) return null;
  if (report.data && report.data.feeders.length === 0) return null;

  return (
    <section
      aria-labelledby="reliability-heading"
      className="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="reliability-heading"
          className="display-title text-2xl font-bold tracking-[-0.02em] text-(--sea-ink)"
        >
          Least reliable feeders
        </h2>
        <p className="text-sm text-(--sea-ink-soft)">
          Share of the {text.label} {WITH_POWER_TEXT}.
        </p>
      </div>

      {report.isPending ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : report.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>Couldn't load feeder uptime.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void report.refetch()}
              className="cursor-pointer"
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : ranked.length === 0 ? (
        <p className="rounded-none border border-dashed border-(--line) px-4 py-6 text-center text-sm text-(--sea-ink-soft)">
          No feeder lost power in the {text.label}.
        </p>
      ) : (
        <ol className="flex flex-col divide-y divide-(--line) rounded-none border border-(--line) bg-(--surface-strong)">
          {ranked.map((feeder, index) => (
            <li key={feeder.feeder}>
              <Link
                to="/map"
                search={{ f: feeder.feeder }}
                aria-label={`${feederLabel(feeder.feeder)}, ${uptimeLabel(feeder.uptimePct)} with power, ${feeder.outages} ${feeder.outages === 1 ? "outage" : "outages"}. Show on map`}
                className="grid grid-cols-[1.5rem_1fr_auto_auto] items-center gap-x-3 px-4 py-3 no-underline transition hover:bg-(--link-bg-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--lagoon)"
              >
                <span className="text-sm tabular-nums text-(--sea-ink-soft)">
                  {index + 1}
                </span>
                <span className="truncate font-semibold text-(--sea-ink)">
                  {feederLabel(feeder.feeder)}
                </span>
                <span className="text-right tabular-nums">
                  <span className="font-bold text-(--sea-ink)">
                    {uptimeLabel(feeder.uptimePct)}
                  </span>
                  <span className="block text-xs text-(--sea-ink-soft)">
                    {feeder.outages}{" "}
                    {feeder.outages === 1 ? "outage" : "outages"}
                  </span>
                </span>
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 text-(--sea-ink-soft)"
                />
              </Link>
            </li>
          ))}
        </ol>
      )}

      <Link to="/uptime" className={cn(LINK, "self-start")}>
        Look up a barangay's power history
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </section>
  );
}
