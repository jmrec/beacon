import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { ChevronRight, MapPin, Search, Zap } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  FEEDER_CAVEAT,
  type FeederCoverage,
  feederCoverage,
  type MappedBarangay,
  useMappedBarangays,
} from "#/components/feeders.ts";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { getUtility } from "#/outages/utilities.ts";

export const Route = createFileRoute("/feeders")({
  component: FeedersPage,
});

const fold = (value: string) =>
  value.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function matches(feeder: FeederCoverage, q: string): boolean {
  if (!q) return true;
  return (
    fold(feeder.label).includes(q) ||
    feeder.municipalities.some((m) => fold(m).includes(q)) ||
    feeder.barangays.some(
      (b) => fold(b.name).includes(q) || fold(b.benecoName).includes(q),
    )
  );
}

const areaLink = (barangay: MappedBarangay) =>
  JSON.stringify([
    {
      kind: "area",
      pcode: barangay.pcode,
      labels: { primary: barangay.name, secondary: barangay.municipality },
    },
  ]);

function FeedersPage() {
  const { u } = useSearch({ from: "__root__" });
  const utility = getUtility(u);
  if (!utility || !utility.capabilities.feeders) {
    return <FeedersUnavailable shortName={utility?.shortName} />;
  }
  return (
    <FeedersDirectory u={u} utilityName={utility?.shortName ?? "BENECO"} />
  );
}

function FeedersUnavailable({ shortName }: { shortName?: string }) {
  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-3">
            <h1 className="display-title text-4xl font-bold text-(--sea-ink) text-balance sm:text-5xl">
              Feeders
            </h1>
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="flex max-w-3xl flex-col gap-8">
          <section className="flex flex-col items-start gap-4 rounded-none border border-(--line) bg-(--surface-strong) p-5 sm:p-6">
            <p className="max-w-[60ch] text-(--sea-ink)">
              {shortName
                ? `${shortName} does not publish a feeder-to-barangay directory, so feeder views are not available for ${shortName}.`
                : "Feeder views need a selected utility. Choose BENECO, the only tracked utility that publishes a feeder-to-barangay directory."}
            </p>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Link
                to="/map"
                search={(prev) => prev}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
              >
                <MapPin aria-hidden="true" className="size-4" />
                Open the map
              </Link>
              <Link
                to="/outages"
                search={(prev) => prev}
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-(--lagoon-deep) underline-offset-4 hover:text-[var(--ed-red)] hover:underline dark:hover:text-[var(--ed-red-ink)]"
              >
                <Zap aria-hidden="true" className="size-4" />
                See outages
              </Link>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}

function FeedersDirectory({
  u,
  utilityName,
}: {
  u: string;
  utilityName: string;
}) {
  const id = useId();
  const barangays = useMappedBarangays(u);
  const [query, setQuery] = useState("");
  const feeders = useMemo(
    () => feederCoverage(barangays.data ?? []),
    [barangays.data],
  );
  const q = fold(query);
  const shown = feeders.filter((f) => matches(f, q));
  const unplaced = (barangays.data ?? []).filter((b) => !b.pcode);

  return (
    <main id="main-content">
      <section className="border-b border-[var(--line)] bg-[var(--surface)]">
        <div className="page-wrap px-4 py-7 sm:py-10">
          <div className="flex max-w-3xl flex-col gap-3">
            <h1 className="display-title text-4xl font-bold text-(--sea-ink) text-balance sm:text-5xl">
              Feeders
            </h1>
            <p className="max-w-[60ch] text-(--sea-ink-soft)">
              Outage notices name feeders, the lines that carry power to an
              area. This is {utilityName}'s list of which barangays each feeder
              reaches. {FEEDER_CAVEAT}
            </p>
          </div>
        </div>
      </section>
      <div className="page-wrap px-4 py-10 sm:py-14">
        <div className="flex max-w-3xl flex-col gap-8">
          <div className="flex flex-col gap-2">
            <label
              htmlFor={id}
              className="text-sm font-semibold text-(--sea-ink)"
            >
              Find a feeder or barangay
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
                value={query}
                disabled={!barangays.data}
                placeholder="Try: Feeder 1 or Poblacion"
                onChange={(e) => setQuery(e.target.value)}
                className="h-11 w-full rounded-none border border-(--input) bg-(--surface-strong) pl-9 pr-3 text-base text-(--sea-ink) outline-none transition placeholder:text-(--sea-ink-soft)/80 focus-visible:border-(--lagoon-deep) focus-visible:ring-2 focus-visible:ring-(--lagoon)/40 disabled:cursor-wait disabled:opacity-60"
              />
            </div>
          </div>

          {barangays.isError ? (
            <div className="flex flex-col items-start gap-3 rounded-none border border-(--line) p-5">
              <p className="font-semibold text-(--sea-ink)">
                The feeder list couldn't be loaded.
              </p>
              <button
                type="button"
                onClick={() => void barangays.refetch()}
                className="cursor-pointer rounded-none border border-(--line) bg-(--surface-strong) px-3 py-1.5 text-sm font-semibold text-(--sea-ink) transition hover:bg-(--link-bg-hover)"
              >
                Try again
              </button>
            </div>
          ) : !barangays.data ? (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 6 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
                <Skeleton key={i} className="h-14 rounded-none" />
              ))}
            </div>
          ) : (
            <section aria-live="polite" className="flex flex-col gap-2">
              <p className="text-sm text-(--sea-ink-soft)">
                {shown.length === feeders.length
                  ? `${feeders.length} feeders`
                  : `${shown.length} of ${feeders.length} feeders match "${query.trim()}"`}
              </p>
              {shown.length === 0 ? (
                <p className="py-2 text-sm text-(--sea-ink-soft)">
                  No feeder, barangay or municipality matches "{query.trim()}".
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {shown.map((feeder) => (
                    <li key={feeder.id}>
                      <FeederRow feeder={feeder} open={!!q} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {unplaced.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="text-lg font-semibold text-(--sea-ink)">
                Not on the map
              </h2>
              <p className="text-sm text-(--sea-ink-soft)">
                {utilityName} lists these barangays, but we couldn't match them
                to a boundary, so the map can't shade them.
              </p>
              <p className="text-sm text-(--sea-ink)">
                {unplaced
                  .map((b) => `${b.benecoName} (${b.municipality})`)
                  .join(" · ")}
              </p>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}

function FeederRow({
  feeder,
  open,
}: {
  feeder: FeederCoverage;
  open: boolean;
}) {
  const [expanded, setExpanded] = useState(open);
  const panelId = `feeder-panel-${feeder.id}`;
  const isOpen = open || expanded;
  const count = feeder.barangays.length;
  return (
    <div className="rounded-none border border-(--line) bg-(--surface-strong)">
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-none text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden="true"
            className={`size-4 shrink-0 text-(--sea-ink-soft) transition-transform ${isOpen ? "rotate-90" : ""}`}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-semibold text-(--sea-ink)">
              {feeder.label}
            </span>
            <span className="truncate text-xs text-(--sea-ink-soft)">
              {count} {count === 1 ? "barangay" : "barangays"} ·{" "}
              {feeder.municipalities.join(", ")}
            </span>
          </span>
        </button>
        {feeder.pcodes.length > 0 && (
          <Link
            to="/map"
            search={{ f: feeder.id }}
            className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-none px-1 text-xs font-semibold text-(--lagoon-deep) underline-offset-4 outline-none hover:text-[var(--ed-red)] hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
          >
            <Zap aria-hidden="true" className="size-3.5" />
            Show on map
          </Link>
        )}
      </div>
      {isOpen && (
        <ul
          id={panelId}
          className="grid gap-x-4 gap-y-1 border-t border-(--line) px-4 py-3 text-sm sm:grid-cols-2"
        >
          {feeder.barangays.map((barangay) => (
            <li
              key={barangay.id}
              className="flex min-w-0 items-baseline justify-between gap-2"
            >
              <span className="min-w-0 truncate text-(--sea-ink)">
                {barangay.name}
                <span className="text-xs text-(--sea-ink-soft)">
                  {" "}
                  · {barangay.municipality}
                </span>
              </span>
              {barangay.pcode ? (
                <span className="flex shrink-0 items-center gap-2 text-xs">
                  <Link
                    to="/map"
                    search={{ v: areaLink(barangay) }}
                    aria-label={`${barangay.name} on the map`}
                    className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-none text-(--lagoon-deep) outline-none hover:text-[var(--ed-red)] hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
                  >
                    <MapPin aria-hidden="true" className="inline size-3.5" />
                  </Link>
                  <Link
                    to="/uptime"
                    search={{ b: barangay.pcode }}
                    className="inline-flex min-h-6 items-center rounded-none font-semibold text-(--lagoon-deep) underline-offset-4 outline-none hover:text-[var(--ed-red)] hover:underline focus-visible:ring-2 focus-visible:ring-ring dark:hover:text-[var(--ed-red-ink)]"
                  >
                    History
                  </Link>
                </span>
              ) : (
                <span className="shrink-0 text-xs text-(--sea-ink-soft)">
                  not on map
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
