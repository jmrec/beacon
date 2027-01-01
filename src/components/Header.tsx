import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { cn } from "cn";
import { Check, ChevronDown, Menu, Settings } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  getUtility,
  listActiveUtilities,
  type UtilityConfig,
} from "#/outages/utilities.ts";
import { DateRangePickerNav } from "./DateRangePicker.tsx";
import HomeAreaChip from "./HomeAreaChip.tsx";
import {
  parseStartPage,
  START_PAGES,
  type StartPage,
  saveStartPage,
  useStartPage,
} from "./start-page.ts";
import ThemeToggle from "./ThemeToggle";
import UtilityDialog from "./UtilityDialog.tsx";
import { Button } from "./ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./ui/sheet";
import { nextUtilitySearch } from "./utility-picker.ts";
import {
  ALL_UTILITIES_LABEL,
  rememberAllUtilities,
  rememberUtility,
} from "./utility-preference.ts";

const NAV = [
  ...START_PAGES.slice(0, 4),
  { to: "/utilities", label: "Utilities" },
  ...START_PAGES.slice(4),
  { value: "analytics", to: "/analytics", label: "Analytics" },
];

const GITHUB_URL = "https://github.com/jmrec/beacon";

export default function Header() {
  const { u } = useSearch({ from: "__root__" });
  const utility = getUtility(u);
  const utilities = listActiveUtilities();
  const nav =
    !utility || utility.capabilities.feeders === false
      ? NAV.filter((item) => item.to !== "/feeders")
      : NAV;
  const pathname = useLocation({ select: (l) => l.pathname });
  const headerRef = useRef<HTMLElement>(null);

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
    <header ref={headerRef} className="sticky top-0 z-50 bg-[var(--header-bg)]">
      <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 bg-[var(--ed-navy-2)] px-4 py-1 text-center text-white">
        <span className="inline-flex shrink-0 items-center bg-white px-1.5 py-0.5 font-mono text-[9px] leading-none font-semibold tracking-[0.14em] text-[var(--ed-navy-2)] uppercase">
          Independent
        </span>
        <p className="min-w-0 font-mono text-[10px] leading-tight font-medium tracking-[0.02em] text-white">
          <span className="sm:hidden">Unofficial PH outage tracker.</span>
          <span className="hidden sm:inline">
            Open power outage tracker for the Philippines — not affiliated with
            BetterGov.ph, any utility, or government agency.
          </span>
        </p>
      </div>
      <nav
        aria-label="Primary"
        className="flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--header-bg)] px-4 py-2"
      >
        <div className="flex min-w-0 items-center gap-1">
          <MobileMenu utilities={utilities} nav={nav} />
          <Link
            to="/"
            className="shrink-0 px-1.5 py-1 font-display text-base font-bold tracking-tight text-[var(--sea-ink)] no-underline sm:px-2"
          >
            Beacon
          </Link>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <span aria-hidden="true" className="h-4 w-px bg-[var(--line)]" />
            <span className="font-mono text-[10px] font-medium tracking-[0.16em] text-[var(--sea-ink-soft)] uppercase">
              PH outage tracker
            </span>
          </span>
        </div>

        <div className="hidden items-center gap-x-1 text-sm font-semibold xl:flex">
          {nav.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="nav-link whitespace-nowrap"
              activeOptions={{ includeSearch: false }}
              activeProps={{
                className:
                  "is-active bg-[var(--ed-navy-tint)] text-[var(--lagoon-deep)]",
              }}
            >
              {item.label}
            </Link>
          ))}
        </div>

        <div className="flex min-w-0 items-center justify-end gap-1.5">
          <HomeAreaChip />
          {utilities.length >= 2 && (
            <div className="hidden items-center gap-1.5 text-xs font-semibold text-[var(--sea-ink-soft)] xl:flex">
              <span className="whitespace-nowrap">Utility</span>
              <UtilitySelect utilities={utilities} />
            </div>
          )}
          {pathname !== "/uptime" && (
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[var(--sea-ink-soft)]">
              <span className="hidden whitespace-nowrap xl:inline">Range</span>
              <DateRangePickerNav />
            </div>
          )}

          <div className="hidden items-center gap-1.5 xl:flex">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex size-8 items-center justify-center rounded-none border border-[var(--input)] bg-background text-foreground transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="sr-only">Go to Beacon GitHub</span>
              <GitHubIcon size={16} />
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
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Settings"
          className="cursor-pointer"
        >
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

function useUtilityNavigator() {
  const { u, scope } = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  const choose = (next: string) => {
    if (next === "") rememberAllUtilities();
    else rememberUtility(next);
    if (next !== u || scope === "national") {
      void navigate({
        to: ".",
        search: (prev) =>
          nextUtilitySearch(prev as Record<string, unknown>, next),
      });
    }
  };
  return { u, choose };
}

function MobileMenu({
  utilities,
  nav,
}: {
  utilities: readonly UtilityConfig[];
  nav: typeof NAV;
}) {
  const [open, setOpen] = useState(false);
  const [utilityDialogOpen, setUtilityDialogOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const { u, choose } = useUtilityNavigator();
  const active = utilities.find((utility) => utility.id === u);
  const utilityLabel = active?.shortName ?? (u || ALL_UTILITIES_LABEL);

  return (
    <>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button
            ref={menuTriggerRef}
            variant="ghost"
            size="icon"
            className="xl:hidden"
            aria-label="Open menu"
          >
            <Menu aria-hidden="true" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-72 gap-0 p-0">
          <SheetHeader className="border-b border-[var(--line)] px-5 py-4">
            <SheetTitle className="font-display tracking-tight">
              Beacon
            </SheetTitle>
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
                    className="flex min-h-11 items-center rounded-none px-3 text-base font-semibold text-[var(--sea-ink-soft)] no-underline transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)]"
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
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Utility: ${utilityLabel}`}
                  onClick={() => {
                    setOpen(false);
                    setUtilityDialogOpen(true);
                  }}
                  className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-1.5 whitespace-nowrap rounded-none border border-[var(--input)] bg-background px-2 text-xs font-medium text-foreground shadow-none outline-none transition focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span>{utilityLabel}</span>
                  <ChevronDown
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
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
              className="flex min-h-11 items-center gap-2 rounded-none px-3 text-sm font-semibold text-[var(--sea-ink-soft)] no-underline transition hover:bg-[var(--link-bg-hover)] hover:text-[var(--sea-ink)]"
            >
              <GitHubIcon size={18} />
              Beacon on GitHub
            </a>
          </div>
        </SheetContent>
      </Sheet>
      {utilities.length >= 2 && (
        <UtilityDialog
          open={utilityDialogOpen}
          onOpenChange={setUtilityDialogOpen}
          utilities={utilities}
          activeId={u}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            menuTriggerRef.current?.focus();
          }}
          onChoose={(next) => {
            choose(next);
            setUtilityDialogOpen(false);
          }}
        />
      )}
    </>
  );
}

function UtilitySelect({ utilities }: { utilities: readonly UtilityConfig[] }) {
  const { u, choose } = useUtilityNavigator();
  const [open, setOpen] = useState(false);

  const active = utilities.find((utility) => utility.id === u);

  const select = (next: string) => {
    setOpen(false);
    choose(next);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Utility: ${active?.shortName ?? (u || ALL_UTILITIES_LABEL)}`}
          className="inline-flex h-8 w-full cursor-pointer items-center justify-between gap-1.5 whitespace-nowrap rounded-none border border-[var(--input)] bg-background px-2 text-xs font-medium text-foreground shadow-none outline-none transition focus-visible:ring-2 focus-visible:ring-ring xl:w-auto xl:justify-normal"
        >
          <span>{active?.shortName ?? (u || ALL_UTILITIES_LABEL)}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Choose utility"
        className="z-50 w-72 p-0"
      >
        <Command label="Search utilities">
          <CommandInput
            placeholder="Try: BENECO or MERALCO"
            aria-label="Search utilities"
          />
          <CommandList label="Utilities" className="max-h-60 touch-pan-y">
            <CommandEmpty>No matching utility</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value="All utilities nationwide"
                onSelect={() => select("")}
                className="text-xs"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-semibold">
                    {ALL_UTILITIES_LABEL}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    Nationwide outages
                  </span>
                </span>
                {!u && (
                  <>
                    <Check
                      aria-hidden="true"
                      className="size-4 shrink-0 text-foreground"
                    />
                    <span className="sr-only"> (current scope)</span>
                  </>
                )}
              </CommandItem>
            </CommandGroup>
            <CommandGroup>
              {utilities.map((utility) => {
                const selected = utility.id === u;
                return (
                  <CommandItem
                    key={utility.id}
                    value={`${utility.shortName} ${utility.name} ${utility.id}`}
                    onSelect={() => select(utility.id)}
                    className="text-xs"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs font-semibold">
                        {utility.shortName}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {utility.name}
                      </span>
                      {selected && (
                        <span className="sr-only"> (current utility)</span>
                      )}
                    </span>
                    {selected && (
                      <Check
                        aria-hidden="true"
                        className="size-4 shrink-0 text-foreground"
                      />
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
        <div className="border-t p-1">
          <Link
            to="/utilities"
            onClick={() => setOpen(false)}
            className="flex min-h-9 items-center justify-between gap-2 rounded-none px-2 py-1.5 text-xs font-semibold text-foreground no-underline transition hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Browse all utilities →
          </Link>
        </div>
      </PopoverContent>
    </Popover>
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
                className="inline-flex min-h-9 cursor-pointer items-center rounded-none border border-[var(--line)] px-3 text-sm font-medium text-[var(--sea-ink-soft)] transition peer-checked:border-[var(--sea-ink)] peer-checked:bg-[var(--sea-ink)] peer-checked:text-[var(--bg-base)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--lagoon)]"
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
