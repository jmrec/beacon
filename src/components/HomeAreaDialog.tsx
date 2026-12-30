import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { Building2, Landmark, MapPin } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { AreaSearchResult } from "#/outages/area-search.ts";
import { searchAreas } from "#/outages/outage.functions.ts";
import { areaContextLabel, areaKindLabel } from "./area-result-label.ts";
import type { HomeArea } from "./home-area.ts";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "./ui/field";

const MAX_QUERY_LENGTH = 100;

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function AreaIcon({ level }: { level: AreaSearchResult["level"] }) {
  if (level === "province") return <Landmark aria-hidden="true" />;
  if (level === "city") return <Building2 aria-hidden="true" />;
  return <MapPin aria-hidden="true" />;
}

export default function HomeAreaDialog({
  open,
  onChoose,
  onSkip,
  changing = false,
  title,
  description,
  error,
  onCloseAutoFocus,
}: {
  /** Shown inline, e.g. when saving the choice failed. */
  error?: string;
  onCloseAutoFocus?: (event: Event) => void;
  title?: string;
  description?: string;
  open: boolean;
  changing?: boolean;
  onChoose: (area: HomeArea) => void;
  onSkip: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    // Reopening starts a fresh search; a previous query would otherwise linger.
    if (open) setQuery("");
  }
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, 200);
  const ready = debounced === trimmed;
  const tooLong = trimmed.length > MAX_QUERY_LENGTH;
  const onMap = useLocation({ select: (l) => l.pathname === "/map" });
  const search = useQuery({
    queryKey: ["area-search", debounced],
    queryFn: () => searchAreas({ data: { query: debounced } }),
    enabled:
      open && ready && trimmed.length > 0 && trimmed.length <= MAX_QUERY_LENGTH,
    staleTime: 5 * 60_000,
  });
  const results = ready && !tooLong ? (search.data ?? []) : [];
  const busy = !ready || search.isPending || search.isFetching;
  const searching = trimmed.length > 0 && !tooLong && busy;
  const noMatches =
    ready &&
    !busy &&
    !tooLong &&
    !search.isError &&
    trimmed.length > 0 &&
    results.length === 0;
  const searchFailed =
    ready &&
    !tooLong &&
    trimmed.length > 0 &&
    search.isError &&
    !search.isFetching;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onSkip();
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="inset-0 top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-4 rounded-none border-0 p-4 sm:inset-auto sm:top-[12dvh] sm:left-[50%] sm:grid sm:h-auto sm:w-full sm:max-w-md sm:translate-x-[-50%] sm:translate-y-0 sm:border sm:p-6"
      >
        <DialogHeader className="text-left">
          <DialogTitle>
            {title ??
              (changing
                ? "Change current area"
                : "Where do you want to start?")}
          </DialogTitle>
          <DialogDescription>
            {description ??
              "Pick your barangay, municipality, or province. Beacon will open on it each time, with its outages. You can change it later from the header."}
          </DialogDescription>
        </DialogHeader>

        <Command
          shouldFilter={false}
          className="min-h-0 flex-1 **:data-[slot=command-input-wrapper]:h-12"
        >
          <FieldGroup className="gap-0">
            <Field data-invalid={tooLong || undefined} className="gap-1">
              <FieldLabel htmlFor={id} className="sr-only">
                Search barangays, municipalities, and provinces
              </FieldLabel>
              <CommandInput
                id={id}
                autoComplete="off"
                aria-invalid={tooLong || undefined}
                aria-describedby={tooLong ? `${id}-error` : undefined}
                maxLength={MAX_QUERY_LENGTH}
                value={query}
                onValueChange={setQuery}
                placeholder="Search barangays, municipalities, or provinces…"
                className="h-12 text-base md:text-sm"
              />
              {tooLong && (
                <FieldError id={`${id}-error`}>
                  Search is limited to {MAX_QUERY_LENGTH} characters. Shorten it
                  to see matches.
                </FieldError>
              )}
            </Field>
          </FieldGroup>

          {error && (
            <Alert variant="destructive" className="mx-3 my-2 w-auto">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {searchFailed && (
            <Alert variant="destructive" className="mx-3 my-2 w-auto">
              <AlertTitle>Couldn't search areas</AlertTitle>
              <AlertDescription>
                <p>Check your connection and try again.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void search.refetch()}
                  className="cursor-pointer"
                >
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <CommandList className="max-h-none min-h-0 flex-1 sm:max-h-[45dvh]">
            {searching && (
              <output className="block px-3 py-2 text-sm text-muted-foreground">
                Searching…
              </output>
            )}

            {!search.isError && results.length > 0 && (
              <CommandGroup>
                {results.map((area) => {
                  const context = areaContextLabel(area);
                  return (
                    <CommandItem
                      key={area.pcode}
                      value={area.pcode}
                      onSelect={() =>
                        onChoose({ pcode: area.pcode, labels: area.labels })
                      }
                      className="cursor-pointer"
                    >
                      <AreaIcon level={area.level} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">
                          {area.labels.primary}
                        </span>
                        {context && (
                          <span className="truncate text-xs text-muted-foreground">
                            {context}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {areaKindLabel(area)}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}

            {noMatches && (
              <CommandEmpty aria-live="polite">
                No area matches "{trimmed}".
              </CommandEmpty>
            )}
          </CommandList>
        </Command>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={onSkip}
            className="cursor-pointer"
          >
            {changing
              ? "Cancel"
              : onMap
                ? "Skip, show the whole map"
                : "Skip for now"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
