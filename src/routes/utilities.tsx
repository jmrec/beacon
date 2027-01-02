import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { cn } from "cn";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { rangeLabel } from "#/components/date-range-display.ts";
import { BROWNOUTBA_HOME_URL } from "#/components/source-attribution.ts";
import { Button } from "#/components/ui/button.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { rememberUtility } from "#/components/utility-preference.ts";
import { getUtilitiesOverview } from "#/outages/outage.functions.ts";
import type { RangeSearch } from "#/outages/outage-range.ts";
import { updatesPausedSince } from "#/outages/utilities.ts";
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
  const { from, to, range } = useSearch({ from: "__root__" });
  const rangeSearch: RangeSearch = { from, to, range };
  const [query, setQuery] = useState("");
  const [island, setIsland] = useState<"all" | IslandGroup>("all");
  const [withNotices, setWithNotices] = useState(false);

  const overview = useQuery<UtilitiesOverview>({
    queryKey: ["utilities-overview", from, to, range],
    queryFn: () => getUtilitiesOverview({ data: { from, to, range } }),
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
    <main id="main-content" className="text-(--sea-ink)">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap flex flex-wrap items-start justify-between gap-4 px-4 py-7 sm:py-10">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="island-kicker m-0">Beacon directory</p>
            <h1 className="display-title text-3xl font-bold tracking-[-0.02em] text-(--sea-ink) sm:text-4xl">
              Electric utilities
            </h1>
            <p className="max-w-[62ch] text-sm text-(--sea-ink-soft) sm:text-base">
              {overview.data
                ? `Beacon tracks ${overview.data.totals.utilities} electric cooperatives and utilities across the Philippines, with outage notices for ${rangeLabel(rangeSearch)}.`
                : `Electric cooperatives and utilities Beacon tracks across the Philippines, with outage notices for ${rangeLabel(rangeSearch)}.`}
            </p>
            <p className="max-w-[62ch] text-xs text-(--sea-ink-soft)">
              Direct utility feeds where available; nationwide outage data via{" "}
              <a
                href={BROWNOUTBA_HOME_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-(--lagoon-deep) underline decoration-current/40 underline-offset-2 transition hover:text-[var(--ed-red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
              >
                brownoutba.com
              </a>
              .
            </p>
          </div>
          <Link
            to="/map"
            search={{ scope: "national", ...rangeSearch }}
            className="inline-flex min-h-10 items-center rounded-none border border-(--line) bg-(--surface-strong) px-3 text-sm font-semibold text-(--sea-ink) no-underline transition hover:bg-(--link-bg-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View on national map
          </Link>
        </div>
      </section>

      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
          <div className="grid grid-cols-3 divide-x divide-(--line) rounded-none border border-(--line) bg-(--surface-strong)">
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
            className="flex flex-col gap-3 rounded-none border border-(--line) bg-(--surface-strong) p-3"
          >
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-(--sea-ink-soft)"
              />
              <input
                type="search"
                aria-label="Search utilities"
                placeholder="Try: BENECO or Benguet"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="h-11 w-full rounded-none border border-(--input) bg-(--bg-base) pl-9 pr-3 text-base text-(--sea-ink) outline-none transition placeholder:text-(--sea-ink-soft)/80 focus-visible:border-(--lagoon-deep) focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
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
                      "min-h-9 cursor-pointer rounded-none border px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
                  "min-h-9 cursor-pointer rounded-none border px-3 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:ml-auto",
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
            <div className="flex flex-col items-start gap-3 rounded-none border border-(--line) bg-(--surface-strong) p-6 text-sm text-(--sea-ink-soft)">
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
                  className="h-40 rounded-none"
                />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-start gap-3 rounded-none border border-dashed border-(--line) bg-(--surface-strong) p-6 text-sm text-(--sea-ink-soft)">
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
                <UtilityCard
                  key={item.id}
                  item={item}
                  rangeSearch={rangeSearch}
                />
              ))}
            </ul>
          )}
        </div>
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
  rangeSearch,
}: {
  item: UtilityOverviewItem;
  rangeSearch: RangeSearch;
}) {
  const hasNotices = item.counts.total > 0;
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-none border border-(--line) bg-(--surface-strong) p-4">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h2 className="min-w-0 text-base font-bold text-(--sea-ink)">
          <Link
            to="/map"
            search={{
              u: item.id,
              ...rangeSearch,
              scope: undefined,
              v: undefined,
              f: undefined,
            }}
            className="flex flex-col gap-0.5 rounded-none no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            "shrink-0 rounded-none px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase tabular-nums",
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
        <span className="rounded-none border border-(--line) px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase">
          {item.municipalityCount}{" "}
          {item.municipalityCount === 1 ? "LGU" : "LGUs"}
        </span>
        <span className="rounded-none border border-(--line) px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase">
          {item.capabilities.unscheduled
            ? "Unscheduled + Scheduled"
            : "Scheduled only"}
        </span>
        {updatesPausedSince(item.id) && (
          <span className="rounded-none border border-(--line) px-2 py-0.5 font-mono text-[10px] font-medium tracking-[0.12em] uppercase">
            Updates paused
          </span>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-(--line) pt-3 text-xs font-semibold">
        <Link
          to="/outages"
          search={{ u: item.id, ...rangeSearch, scope: undefined }}
          onClick={() => rememberUtility(item.id)}
          aria-label={`${item.shortName} outages`}
          className="inline-flex min-h-9 items-center rounded-none px-2 text-(--lagoon-deep) no-underline transition hover:bg-(--line) hover:text-[var(--ed-red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
        >
          Outages
        </Link>
        <Link
          to="/uptime"
          search={{ u: item.id, scope: undefined }}
          onClick={() => rememberUtility(item.id)}
          aria-label={`${item.shortName} power history`}
          className="inline-flex min-h-9 items-center rounded-none px-2 text-(--lagoon-deep) no-underline transition hover:bg-(--line) hover:text-[var(--ed-red)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
        >
          Power history
        </Link>
      </div>
    </li>
  );
}
