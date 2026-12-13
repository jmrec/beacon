import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { PERIOD_OPTIONS } from "#/outages/outage-period.ts";
import type { OutagePeriod } from "#/outages/types.ts";
import HomeAreaChip from "./HomeAreaChip.tsx";
import ThemeToggle from "./ThemeToggle";

export default function Header() {
  const { period } = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  const setPeriod = (next: OutagePeriod) =>
    void navigate({ to: ".", search: (prev) => ({ ...prev, period: next }) });

  return (
    <header className="sticky top-0 z-50 border-b border-[var(--line)] bg-[var(--header-bg)] px-4 backdrop-blur-lg">
      <nav className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 lg:flex-nowrap lg:py-4">
        <h2 className="hidden flex-shrink-0 text-base font-semibold tracking-tight lg:block">
          <Link
            to="/"
            search={{ v: undefined }}
            className="items-center px-3 py-1.5 text-sm text-[var(--sea-ink)] no-underline lg:px-4 lg:py-2"
          >
            Beacon
          </Link>
        </h2>

        <div className="order-last flex w-full items-center justify-around gap-x-4 pb-1 text-sm font-semibold lg:order-none lg:w-auto lg:justify-start lg:pb-0">
          <Link
            to="/map"
            search={{ v: undefined }}
            className="nav-link"
            activeProps={{ className: "nav-link is-active" }}
          >
            Map
          </Link>
          <Link
            to="/outages"
            className="nav-link"
            activeProps={{ className: "nav-link is-active" }}
          >
            Outages
          </Link>
          <Link
            to="/uptime"
            className="nav-link"
            activeProps={{ className: "nav-link is-active" }}
          >
            Uptime
          </Link>
          <Link
            to="/feeders"
            className="nav-link"
            activeProps={{ className: "nav-link is-active" }}
          >
            Feeders
          </Link>
          <Link
            to="/about"
            className="nav-link"
            activeProps={{ className: "nav-link is-active" }}
          >
            About
          </Link>
        </div>

        <div className="flex w-full min-w-0 items-center justify-end gap-1.5 lg:w-auto lg:gap-2">
          <HomeAreaChip />
          <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--sea-ink-soft)]">
            <span className="hidden lg:inline">Period</span>
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value as OutagePeriod)}
              className="h-8 cursor-pointer rounded-md border bg-background px-2 text-xs font-medium shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:border-input dark:bg-input/30"
              aria-label="Outage period"
            >
              {PERIOD_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <a
            href="https://github.com/jmrec/beacon"
            target="_blank"
            rel="noreferrer"
            className="hidden rounded-xl p-2 text-[var(--sea-ink-soft)] transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)] lg:block"
          >
            <span className="sr-only">Go to Beacon GitHub</span>
            <svg viewBox="0 0 16 16" aria-hidden="true" width="24" height="24">
              <path
                fill="currentColor"
                d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.012 8.012 0 0 0 16 8c0-4.42-3.58-8-8-8z"
              />
            </svg>
          </a>

          <ThemeToggle />
        </div>
      </nav>
    </header>
  );
}
