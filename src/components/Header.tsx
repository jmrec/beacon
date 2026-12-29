import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { cn } from "cn";
import { Check, ChevronDown, Menu, Search, Settings } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { PERIOD_OPTIONS } from "#/outages/outage-period.ts";
import type { OutagePeriod } from "#/outages/types.ts";
import {
  getUtility,
  listActiveUtilities,
  type UtilityConfig,
} from "#/outages/utilities.ts";
import HomeAreaChip from "./HomeAreaChip.tsx";
import {
  parseStartPage,
  START_PAGES,
  type StartPage,
  saveStartPage,
  useStartPage,
} from "./start-page.ts";
import ThemeToggle from "./ThemeToggle";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./ui/sheet";

const NAV = [
  ...START_PAGES.slice(0, 4),
  { to: "/utilities", label: "Utilities" },
  ...START_PAGES.slice(4),
  { value: "analytics", to: "/analytics", label: "Analytics" },
  { value: "about", to: "/about", label: "About" },
];

const GITHUB_URL = "https://github.com/jmrec/beacon";

export default function Header() {
  const { period, u } = useSearch({ from: "__root__" });
  const utility = getUtility(u);
  const utilities = listActiveUtilities();
  const nav =
    utility?.capabilities.feeders === false
      ? NAV.filter((item) => item.to !== "/feeders")
      : NAV;
  const pathname = useLocation({ select: (l) => l.pathname });
  const navigate = useNavigate();
  const headerRef = useRef<HTMLElement>(null);
  const setPeriod = (next: OutagePeriod) =>
    void navigate({ to: ".", search: (prev) => ({ ...prev, period: next }) });

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const sync = () =>
      document.documentElement.style.setProperty(
        "--header-height",
        `${el.offsetHeight}px`,
      );
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-50 border-b border-[var(--line)] bg-[var(--header-bg)] px-4 backdrop-blur-lg"
    >
      <nav className="flex items-center justify-between gap-3 py-2 lg:py-4">
        <div className="flex min-w-0 items-center gap-1">
          <MobileMenu utilities={utilities} nav={nav} />
          <Link
            to="/"
            className="shrink-0 px-2 py-1.5 text-sm font-semibold tracking-tight text-[var(--sea-ink)] no-underline lg:px-4 lg:py-2 lg:text-base"
          >
            Beacon
          </Link>
        </div>

        <div className="hidden items-center gap-x-4 text-sm font-semibold xl:flex">
          {nav.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="nav-link whitespace-nowrap"
              activeOptions={{ includeSearch: false }}
              activeProps={{ className: "is-active" }}
            >
              {item.label}
            </Link>
          ))}
        </div>

        <div className="flex min-w-0 items-center justify-end gap-1.5 lg:gap-2">
          <HomeAreaChip />
          {utilities.length >= 2 && (
            <div className="hidden items-center gap-1.5 text-xs font-semibold text-[var(--sea-ink-soft)] xl:flex">
              <span className="whitespace-nowrap">Utility</span>
              <UtilitySelect utilities={utilities} />
            </div>
          )}
          {pathname !== "/uptime" && (
            <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--sea-ink-soft)]">
              <span className="hidden whitespace-nowrap xl:inline">Period</span>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as OutagePeriod)}
                className="h-8 cursor-pointer rounded-md border bg-background px-2 text-xs font-medium shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring dark:border-input dark:bg-input/30"
                aria-label="Outage period"
              >
                {PERIOD_OPTIONS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="hidden items-center gap-2 xl:flex">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="rounded-xl p-2 text-[var(--sea-ink-soft)] transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)]"
            >
              <span className="sr-only">Go to Beacon GitHub</span>
              <GitHubIcon />
            </a>
            <ThemeToggle />
            <SettingsMenu />
          </div>
        </div>
      </nav>
    </header>
  );
}

function SettingsMenu() {
  const startPage = useStartPage();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="Settings">
          <Settings aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Open Beacon on</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={startPage}
          onValueChange={(value) => saveStartPage(parseStartPage(value))}
        >
          {START_PAGES.map((page) => (
            <DropdownMenuRadioItem key={page.value} value={page.value}>
              {page.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileMenu({
  utilities,
  nav,
}: {
  utilities: readonly UtilityConfig[];
  nav: typeof NAV;
}) {
  const [open, setOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setPickerOpen(false);
  };
  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="xl:hidden"
          aria-label="Open menu"
        >
          <Menu aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="w-72 gap-0 p-0"
        onEscapeKeyDown={(event) => {
          if (pickerOpen) event.preventDefault();
        }}
      >
        <SheetHeader className="border-b border-[var(--line)] px-5 py-4">
          <SheetTitle>Beacon</SheetTitle>
          <SheetDescription className="sr-only">
            Pages and settings
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-col gap-6 overflow-y-auto px-3 py-4">
          <ul className="flex flex-col">
            {nav.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  onClick={() => setOpen(false)}
                  className="flex min-h-11 items-center rounded-lg px-3 text-base font-semibold text-[var(--sea-ink-soft)] no-underline transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)]"
                  activeOptions={{ includeSearch: false }}
                  activeProps={{
                    className:
                      "bg-[var(--link-bg-hover)] text-[var(--sea-ink)]",
                    "aria-current": "page",
                  }}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>

          <StartPageChoice />

          {utilities.length >= 2 && (
            <div className="flex flex-col gap-2 border-t border-[var(--line)] px-3 pt-4">
              <span className="text-sm font-semibold text-[var(--sea-ink)]">
                Utility
              </span>
              <UtilitySelect
                utilities={utilities}
                onSelect={() => setOpen(false)}
                onOpenChange={setPickerOpen}
              />
            </div>
          )}

          <div className="flex items-center justify-between border-t border-[var(--line)] px-3 pt-4">
            <span className="text-sm font-semibold text-[var(--sea-ink)]">
              Theme
            </span>
            <ThemeToggle />
          </div>

          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-[var(--sea-ink-soft)] no-underline transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)]"
          >
            <GitHubIcon size={18} />
            Beacon on GitHub
          </a>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function UtilitySelect({
  utilities,
  onSelect,
  onOpenChange,
}: {
  utilities: readonly UtilityConfig[];
  onSelect?: () => void;
  onOpenChange?: (open: boolean) => void;
}) {
  const { u } = useSearch({ from: "__root__" });
  const scope = (useSearch({ strict: false }) as { scope?: string }).scope;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  const active = utilities.find((utility) => utility.id === u);
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? utilities.filter((utility) =>
        [utility.shortName, utility.name, utility.id].some((value) =>
          value.toLowerCase().includes(normalizedQuery),
        ),
      )
    : utilities;
  const optionIndex = Math.min(activeIndex, Math.max(filtered.length - 1, 0));
  const activeOption = filtered[optionIndex];
  const activeOptionId = activeOption
    ? `${listboxId}-${activeOption.id}`
    : undefined;

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        onOpenChange?.(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open || !activeOptionId) return;
    document
      .getElementById(activeOptionId)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeOptionId]);

  const close = (returnFocus: boolean) => {
    setOpen(false);
    onOpenChange?.(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  const choose = (next: string) => {
    close(!onSelect);
    setQuery("");
    if (next !== u || scope === "national") {
      void navigate({
        to: ".",
        search: (prev) => {
          const {
            v: _v,
            f: _f,
            b: _b,
            scope: _scope,
            ...rest
          } = prev as Record<string, unknown>;
          return { ...rest, u: next };
        },
      });
    }
    onSelect?.();
  };

  return (
    <fieldset
      ref={rootRef}
      className="relative m-0 min-w-0 w-full border-0 p-0 xl:w-auto"
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) {
          close(false);
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Utility: ${active?.shortName ?? u}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => {
          if (open) {
            close(false);
            return;
          }
          setQuery("");
          setActiveIndex(0);
          setOpen(true);
          onOpenChange?.(true);
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(true);
          }
        }}
        className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-1.5 whitespace-nowrap rounded-md border bg-background px-2 text-xs font-medium shadow-xs outline-none transition focus-visible:ring-2 focus-visible:ring-ring xl:w-auto xl:justify-normal dark:border-input dark:bg-input/30"
      >
        <span>{active?.shortName ?? u}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>

      {open && (
        <div className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md xl:left-auto xl:right-0 xl:w-72">
          <div className="border-b p-1.5">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <input
                ref={inputRef}
                type="search"
                autoComplete="off"
                role="combobox"
                aria-label="Search utilities"
                placeholder="Search utility…"
                aria-expanded="true"
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    if (filtered.length === 0) return;
                    setActiveIndex((index) => (index + 1) % filtered.length);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    if (filtered.length === 0) return;
                    setActiveIndex(
                      (index) =>
                        (index - 1 + filtered.length) % filtered.length,
                    );
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    if (activeOption) choose(activeOption.id);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    close(true);
                  }
                }}
                className="h-8 w-full rounded-sm border bg-background pl-7 pr-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring dark:border-input dark:bg-input/30"
              />
            </div>
          </div>
          <div
            id={listboxId}
            role="listbox"
            aria-label="Utilities"
            className="max-h-60 overflow-y-auto p-1"
          >
            {filtered.length === 0 ? (
              <p
                role="presentation"
                className="px-2 py-3 text-center text-xs text-muted-foreground"
              >
                No utilities found
              </p>
            ) : (
              filtered.map((utility, index) => {
                const selected = utility.id === u;
                return (
                  <div key={utility.id} role="none">
                    <button
                      type="button"
                      role="option"
                      id={`${listboxId}-${utility.id}`}
                      aria-selected={selected}
                      tabIndex={-1}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(utility.id)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        index === optionIndex && "bg-accent",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-xs font-semibold">
                          {utility.shortName}
                        </span>
                        <span className="truncate text-xs text-muted-foreground">
                          {utility.name}
                        </span>
                      </span>
                      {selected && (
                        <Check
                          aria-hidden="true"
                          className="size-4 shrink-0 text-foreground"
                        />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
          <div className="border-t p-1">
            <Link
              to="/utilities"
              onClick={() => {
                close(false);
                onSelect?.();
              }}
              className="flex min-h-9 items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-xs font-semibold text-foreground no-underline transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Browse all utilities →
            </Link>
          </div>
        </div>
      )}
    </fieldset>
  );
}

function StartPageChoice() {
  const id = useId();
  const startPage = useStartPage();
  return (
    <fieldset className="flex flex-col gap-2 border-t border-[var(--line)] px-3 pt-4">
      <legend className="float-left mb-2 w-full text-sm font-semibold text-[var(--sea-ink)]">
        Open Beacon on
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {START_PAGES.map((page) => {
          const inputId = `${id}-${page.value}`;
          return (
            <span key={page.value}>
              <input
                type="radio"
                id={inputId}
                name={id}
                value={page.value}
                checked={startPage === page.value}
                onChange={() => saveStartPage(page.value as StartPage)}
                className="peer sr-only"
              />
              <label
                htmlFor={inputId}
                className="inline-flex min-h-9 cursor-pointer items-center rounded-full border border-[var(--line)] px-3 text-sm font-medium text-[var(--sea-ink-soft)] transition peer-checked:border-[var(--sea-ink)] peer-checked:bg-[var(--sea-ink)] peer-checked:text-[var(--bg-base)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--lagoon)]"
              >
                {page.label}
              </label>
            </span>
          );
        })}
      </div>
    </fieldset>
  );
}

function GitHubIcon({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" width={size} height={size}>
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.012 8.012 0 0 0 16 8c0-4.42-3.58-8-8-8z"
      />
    </svg>
  );
}
