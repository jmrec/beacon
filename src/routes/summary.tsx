import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useHydrated,
  useSearch,
} from "@tanstack/react-router";
import { ArrowRight, CircleCheck, MapPin, Zap, ZapOff } from "lucide-react";
import { useState } from "react";
import HomeAreaDialog from "#/components/HomeAreaDialog.tsx";
import {
  type HomeArea,
  homeAreaUtilityId,
  isAreaForUtility,
  saveHomeArea,
  useHomeArea,
} from "#/components/home-area.ts";
import PinnedAreas from "#/components/PinnedAreas.tsx";
import type { SheetNode } from "#/components/sheet.ts";
import { areaLevelOf } from "#/components/sheet.ts";
import {
  type AreaOutage,
  areaStatus,
  leastReliable,
  summaryWindow,
  WINDOW_TEXT,
} from "#/components/summary.ts";
import UptimeStrip from "#/components/UptimeStrip.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import {
  getBarangayUptime,
  getOutageFeed,
  getOutageOverlay,
  getUptime,
} from "#/outages/outage.functions.ts";
import { dateTimeText } from "#/outages/outage-time.ts";
import type { Outage, OutageFeed, OutagePeriod } from "#/outages/types.ts";
import type { BarangayUptime, UptimeWindow } from "#/outages/uptime.ts";
import { feederLabel, uptimeLabel } from "#/outages/uptime-format.ts";
import { getUtility } from "#/outages/utilities.ts";

export const Route = createFileRoute("/summary")({
  head: () => ({ meta: [{ title: "Summary · Beacon" }] }),
  component: SummaryPage,
});

const LINK =
  "inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]";

function SummaryPage() {
  const { period } = Route.useSearch();
  const { u } = useSearch({ from: "__root__" });
  const window = summaryWindow(period);
  const utility = getUtility(u);

  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-5">
            {utility && !utility.capabilities.unscheduled && (
              <p
                role="note"
                className="rounded-none border border-(--line) bg-(--surface-strong) px-4 py-3 text-sm text-(--sea-ink-soft)"
              >
                {utility.shortName} currently provides scheduled advisories only
                — live unscheduled outages are not available yet. An empty
                "Today" view does not mean there are no outages.
              </p>
            )}
            <HomeSection window={window} utilityId={u} />
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="flex max-w-3xl flex-col gap-10">
          <PinnedAreas window={window} />
          <ReliabilitySection period={period} window={window} utilityId={u} />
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
  utilityId: string;
}) {
  const hydrated = useHydrated();
  const home = useHomeArea();
  const [choosing, setChoosing] = useState(false);

  if (!hydrated) return <HomeSkeleton />;

  return (
    <section aria-labelledby="home-heading" className="flex flex-col gap-6">
      {home && isAreaForUtility(home, utilityId) ? (
        <HomeStatus home={home} window={window} utilityId={utilityId} />
      ) : home ? (
        <CrossUtilityHome
          home={home}
          utilityId={utilityId}
          onChoose={() => setChoosing(true)}
        />
      ) : (
        <div className="flex flex-col items-start gap-4">
          <h2
            id="home-heading"
            className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
          >
            Is your current area affected?
          </h2>
          <p className="max-w-[60ch] text-(--sea-ink-soft)">
            Set your current area to see whether it has an outage, how often it
            has power, and its next planned outage.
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
          saveHomeArea({ ...area, utilityId: area.utilityId ?? utilityId });
          setChoosing(false);
        }}
        onSkip={() => setChoosing(false)}
      />
    </section>
  );
}

function CrossUtilityHome({
  home,
  utilityId,
  onChoose,
}: {
  home: HomeArea;
  utilityId: string;
  onChoose: () => void;
}) {
  const savedUtilityId = homeAreaUtilityId(home);
  const savedUtility =
    getUtility(savedUtilityId)?.shortName ?? savedUtilityId.toUpperCase();
  const activeUtility =
    getUtility(utilityId)?.shortName ?? utilityId.toUpperCase();
  return (
    <div className="flex flex-col items-start gap-3" role="note">
      <h2
        id="home-heading"
        className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
      >
        {home.labels.primary}
      </h2>
      <p className="max-w-[60ch] text-(--sea-ink-soft)">
        Your saved area is in {savedUtility}. Switch utility or pick an area in{" "}
        {activeUtility}.
      </p>
      <Button variant="outline" onClick={onChoose}>
        <MapPin aria-hidden="true" />
        Pick an area in {activeUtility}
      </Button>
    </div>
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

function outageLink({ outage }: AreaOutage): string {
  const node: SheetNode = {
    kind: "outage",
    outageId: outage.outageId,
    scheduled: outage.kind === "scheduled",
  };
  return JSON.stringify([node]);
}

function detailOf({ outage }: AreaOutage, feed: OutageFeed | undefined) {
  const list =
    outage.kind === "scheduled" ? feed?.scheduled : feed?.unscheduled;
  return list?.find((o) => o.id === outage.outageId) ?? null;
}

function HomeStatus({
  home,
  window,
  utilityId,
}: {
  home: HomeArea;
  window: UptimeWindow;
  utilityId: string;
}) {
  const overlay = useQuery({
    queryKey: ["outage-overlay", "today", utilityId],
    queryFn: () => getOutageOverlay({ data: { period: "today", utilityId } }),
  });
  const feed = useQuery({
    queryKey: ["beneco", "today", utilityId],
    queryFn: () => getOutageFeed({ data: { period: "today", utilityId } }),
  });
  const isBarangay = areaLevelOf(home.pcode) === "barangay";
  const history = useQuery({
    queryKey: ["barangay-uptime", window, home.pcode, utilityId],
    queryFn: () =>
      getBarangayUptime({ data: { window, pcode: home.pcode, utilityId } }),
    enabled: isBarangay,
  });

  const name = home.labels.primary;
  const status = overlay.data ? areaStatus(overlay.data, home.pcode) : null;
  const scheduledOnly =
    getUtility(utilityId)?.capabilities.unscheduled === false;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 items-start gap-2.5">
          {status && <StatusIcon ongoing={status.ongoing.length > 0} />}
          <div className="flex min-w-0 flex-col gap-1">
            {status || overlay.isError ? (
              <h2
                id="home-heading"
                className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) text-balance"
              >
                {status
                  ? status.ongoing.length > 0
                    ? `Outage in ${name} now`
                    : scheduledOnly
                      ? `No scheduled outage in ${name} right now`
                      : `No outage in ${name} right now`
                  : name}
              </h2>
            ) : (
              <Skeleton className="h-9 w-72" />
            )}
            <p className="text-(--sea-ink-soft)">
              {[home.labels.secondary, home.labels.tertiary]
                .filter(Boolean)
                .join(", ") || "Current area"}
            </p>
          </div>
        </div>
        <Link
          to="/map"
          search={{ v: areaLink(home) }}
          className={`${LINK} ml-auto`}
        >
          <MapPin aria-hidden="true" className="size-4" />
          Show on map
        </Link>
      </div>

      {overlay.isError && (
        <p className="text-sm text-rose-700 dark:text-rose-300">
          Couldn't load current outages.{" "}
          <button
            type="button"
            onClick={() => void overlay.refetch()}
            className="cursor-pointer font-semibold underline underline-offset-4"
          >
            Try again
          </button>
        </p>
      )}

      {status && status.ongoing.length > 0 && (
        <OutageRows
          items={status.ongoing}
          feed={feed.data}
          name={name}
          describe={(o) => {
            const start = `Off ${dateTimeText(o?.startsAt) || "—"}`;
            const end = dateTimeText(o?.endsAt);
            return end ? `${start} · expected back ${end}` : start;
          }}
        />
      )}
      {status && status.ongoing.length === 0 && status.restored.length > 0 && (
        <OutageRows
          items={status.restored}
          feed={feed.data}
          name={name}
          restored
          describe={(o) =>
            o?.endsAt ? `Restored ${dateTimeText(o.endsAt)}` : "Restored"
          }
        />
      )}

      {isBarangay ? (
        <HomeHistory
          query={history}
          name={name}
          pcode={home.pcode}
          window={window}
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
      className={`mt-1.5 size-7 shrink-0 ${
        ongoing ? "text-rose-600 dark:text-rose-400" : "text-(--lagoon-deep)"
      }`}
    />
  );
}

function OutageRows({
  items,
  feed,
  name,
  restored = false,
  describe,
}: {
  items: AreaOutage[];
  feed: OutageFeed | undefined;
  name: string;
  restored?: boolean;
  describe: (outage: Outage | null) => string;
}) {
  return (
    <ul className="flex flex-col divide-y divide-(--line) rounded-none border border-(--line) bg-(--surface-strong)">
      {items.map((item) => {
        const detail = detailOf(item, feed);
        const purpose = detail?.purpose?.trim() ?? "";
        return (
          <li
            key={item.outage.key}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              {restored ? (
                <CircleCheck
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
              ) : (
                <ZapOff
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400"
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
              search={{ v: outageLink(item) }}
              className={`${LINK} ml-auto`}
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
  query,
  name,
  pcode,
  window,
}: {
  query: { data?: BarangayUptime | null; isError: boolean; isPending: boolean };
  name: string;
  pcode: string;
  window: UptimeWindow;
}) {
  const text = WINDOW_TEXT[window as "24h" | "7d"];
  if (query.isPending) return <Skeleton className="h-16 w-full" />;
  if (query.isError || !query.data) {
    return (
      <p className="text-sm text-(--sea-ink-soft)">
        No power history for {name} yet.
      </p>
    );
  }
  const report = query.data;
  const next = report.planned[0];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-(--sea-ink)">
          <span className="text-2xl font-bold tabular-nums tracking-[-0.02em]">
            {uptimeLabel(report.uptimePct)}
          </span>{" "}
          <span className="text-sm text-(--sea-ink-soft)">
            {report.uptimePct === null ? "" : "with power · "}
            {text.label}
          </span>
        </p>
        <Link
          to="/uptime"
          search={{ b: pcode, w: window }}
          className={`${LINK} ml-auto`}
        >
          Power history
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      </div>
      <UptimeStrip
        bars={report.bars}
        label={`${name}, one bar per ${text.span}`}
      />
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
        ) : (
          "No planned outages posted for the next two weeks."
        )}
      </p>
    </div>
  );
}

function ReliabilitySection({
  period,
  window,
  utilityId,
}: {
  period: OutagePeriod;
  window: UptimeWindow;
  utilityId: string;
}) {
  const text = WINDOW_TEXT[window as "24h" | "7d"];
  const capabilities = getUtility(utilityId)?.capabilities;
  const feedersEnabled = capabilities?.feeders !== false;
  const report = useQuery({
    queryKey: ["uptime", window, utilityId],
    queryFn: () => getUptime({ data: { window, utilityId } }),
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
          Share of the {text.label} with power
          {period === "last_week"
            ? ", since uptime is kept as a rolling window"
            : ""}
          .
        </p>
      </div>

      {report.isPending ? (
        <div aria-hidden="true" className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : report.isError ? (
        <p className="text-sm text-rose-700 dark:text-rose-300">
          Couldn't load feeder uptime.{" "}
          <button
            type="button"
            onClick={() => void report.refetch()}
            className="cursor-pointer font-semibold underline underline-offset-4"
          >
            Try again
          </button>
        </p>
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

      <Link to="/uptime" className={`${LINK} self-start`}>
        Look up a barangay's power history
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Link>
    </section>
  );
}
