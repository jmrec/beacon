import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { cn } from "cn";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "#/components/ui/button.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { getUtilitiesOverview } from "#/outages/outage.functions.ts";
import { getPeriodLabel } from "#/outages/outage-period.ts";
import type {
  IslandGroup,
  UtilitiesOverview,
  UtilityOverviewItem,
} from "#/outages/utilities-overview.ts";

export const Route = createFileRoute("/utilities")({
  head: () => ({ meta: [{ title: "Electric utilities · Beacon" }] }),
  component: UtilitiesPage,
});

const ISLANDS: { value: "all" | IslandGroup; label: string }[] = [
  { value: "all", label: "All" },
  { value: "luzon", label: "Luzon" },
  { value: "visayas", label: "Visayas" },
  { value: "mindanao", label: "Mindanao" },
];

function matchesQuery(item: UtilityOverviewItem, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [item.shortName, item.name, item.id, item.island].some((value) =>
    value.toLowerCase().includes(needle),
  );
}

function UtilitiesPage() {
  const { period } = useSearch({ from: "__root__" });
  const [query, setQuery] = useState("");
  const [island, setIsland] = useState<"all" | IslandGroup>("all");
  const [withNotices, setWithNotices] = useState(false);

  const overview = useQuery<UtilitiesOverview>({
    queryKey: ["utilities-overview", period],
    queryFn: () => getUtilitiesOverview({ data: { period } }),
    staleTime: 60_000,
  });

  const utilities = overview.data?.utilities ?? [];
  const filtered = useMemo(
    () =>
      utilities.filter(
        (item) =>
          (island === "all" || item.island === island) &&
          (!withNotices || item.counts.total > 0) &&
          matchesQuery(item, query),
      ),
    [utilities, island, withNotices, query],
  );

  const clearFilters = () => {
    setQuery("");
    setIsland("all");
    setWithNotices(false);
  };

  return (
    <main className="page-wrap px-4 py-10 text-(--sea-ink) sm:py-14">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="island-kicker m-0">Beacon directory</p>
            <h1 className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) sm:text-4xl">
              Electric utilities
            </h1>
            <p className="max-w-[62ch] text-sm text-(--sea-ink-soft) sm:text-base">
              Electric cooperatives and utilities Beacon tracks across the
              Philippines, with outage notices for {getPeriodLabel(period)}.
            </p>
          </div>
          <Link
            to="/map"
            search={{ scope: "national", period }}
            className="inline-flex min-h-10 items-center rounded-lg border border-(--line) bg-(--surface-strong) px-3 text-sm font-semibold text-(--sea-ink) no-underline transition hover:bg-(--link-bg-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View on national map
          </Link>
        </div>

        <div className="grid grid-cols-3 divide-x divide-(--line) rounded-xl border border-(--line) bg-(--surface-strong)">
          <Stat
            label="Utilities tracked"
            value={overview.data?.totals.utilities}
            pending={overview.isPending}
          />
          <Stat
            label="With notices"
            value={overview.data?.totals.utilitiesWithNotices}
            pending={overview.isPending}
          />
          <Stat
            label="Total notices"
            value={overview.data?.totals.notices}
            pending={overview.isPending}
          />
        </div>

        <search
          aria-label="Filter utilities"
          className="flex flex-col gap-3 rounded-xl border border-(--line) bg-(--surface-strong) p-3"
        >
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-(--sea-ink-soft)"
            />
            <input
              type="search"
              aria-label="Search utilities"
              placeholder="Search utility or province…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-11 w-full rounded-lg border border-(--line) bg-(--bg-base) pl-9 pr-3 text-base text-(--sea-ink) outline-none transition placeholder:text-(--sea-ink-soft)/80 focus-visible:border-(--lagoon-deep) focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
              <legend className="sr-only">Island group</legend>
              {ISLANDS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={island === option.value}
                  onClick={() => setIsland(option.value)}
                  className={cn(
                    "min-h-9 cursor-pointer rounded-full border px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    island === option.value
                      ? "border-(--sea-ink) bg-(--sea-ink) text-(--bg-base)"
                      : "border-(--line) bg-(--surface) text-(--sea-ink-soft) hover:bg-(--link-bg-hover)",
                  )}
                >
                  {option.label}
                </button>
              ))}
            </fieldset>
            <button
              type="button"
              aria-pressed={withNotices}
              onClick={() => setWithNotices((value) => !value)}
              className={cn(
                "min-h-9 cursor-pointer rounded-full border px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:ml-auto",
                withNotices
                  ? "border-amber-700 bg-amber-500/20 text-amber-800 dark:border-amber-400 dark:text-amber-300"
                  : "border-(--line) bg-(--surface) text-(--sea-ink-soft) hover:bg-(--link-bg-hover)",
              )}
            >
              With notices only
            </button>
          </div>
        </search>

        {overview.isError ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-(--line) bg-(--surface-strong) p-6 text-sm text-(--sea-ink-soft)">
            <p>Couldn't load the utility directory.</p>
            <Button variant="outline" onClick={() => void overview.refetch()}>
              Try again
            </Button>
          </div>
        ) : overview.isPending ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton
                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
                key={index}
                className="h-40 rounded-xl"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-(--line) bg-(--surface-strong) p-6 text-sm text-(--sea-ink-soft)">
            <p>No utilities match your search or filters.</p>
            <Button variant="outline" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        ) : (
          <ul
            aria-label="Electric utilities"
            className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
          >
            {filtered.map((item) => (
              <UtilityCard key={item.id} item={item} period={period} />
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

function Stat({
  label,
  value,
  pending,
}: {
  label: string;
  value: number | undefined;
  pending: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 p-3 sm:p-4">
      <span className="text-xs leading-snug text-(--sea-ink-soft)">
        {label}
      </span>
      {pending ? (
        <Skeleton className="h-7 w-12" />
      ) : (
        <span className="text-2xl font-bold tabular-nums text-(--sea-ink)">
          {value ?? "—"}
        </span>
      )}
    </div>
  );
}

function UtilityCard({
  item,
  period,
}: {
  item: UtilityOverviewItem;
  period: "today" | "this_week" | "last_week";
}) {
  const hasNotices = item.counts.total > 0;
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-(--line) bg-(--surface-strong) p-4">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h2 className="min-w-0 text-base font-bold text-(--sea-ink)">
          <Link
            to="/map"
            search={{
              u: item.id,
              period,
              scope: undefined,
              v: undefined,
              f: undefined,
            }}
            className="flex flex-col gap-0.5 rounded-md no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="underline-offset-4 hover:underline">
              {item.shortName}
            </span>
            <span className="text-sm font-normal leading-snug text-(--sea-ink-soft)">
              {item.name}
            </span>
          </Link>
        </h2>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums",
            hasNotices
              ? "bg-amber-500/15 text-amber-800 dark:text-amber-300"
              : "bg-muted text-muted-foreground",
          )}
        >
          {hasNotices
            ? `${item.counts.total} ${item.counts.total === 1 ? "notice" : "notices"}`
            : "No notices"}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-(--sea-ink-soft)">
        <span className="rounded-full border border-(--line) px-2 py-0.5 font-medium">
          {item.municipalityCount}{" "}
          {item.municipalityCount === 1 ? "LGU" : "LGUs"}
        </span>
        <span className="rounded-full border border-(--line) px-2 py-0.5 font-medium">
          {item.capabilities.unscheduled
            ? "Live + Scheduled"
            : "Scheduled only"}
        </span>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-(--line) pt-3 text-xs font-semibold">
        <Link
          to="/outages"
          search={{ u: item.id, period, scope: undefined }}
          aria-label={`${item.shortName} outages`}
          className="inline-flex min-h-9 items-center rounded-md px-2 text-(--lagoon-deep) no-underline transition hover:bg-(--line) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Outages
        </Link>
        <Link
          to="/uptime"
          search={{ u: item.id, scope: undefined }}
          aria-label={`${item.shortName} uptime`}
          className="inline-flex min-h-9 items-center rounded-md px-2 text-(--lagoon-deep) no-underline transition hover:bg-(--line) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Uptime
        </Link>
      </div>
    </li>
  );
}
