import { useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "@tanstack/react-router";
import { Building2, Landmark, Loader2, Locate, MapPin } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { AreaSearchResult } from "#/outages/area-search.ts";
import { searchAreas } from "#/outages/outage.functions.ts";
import { DEFAULT_UTILITY_ID } from "#/outages/utilities.ts";
import { env } from "../env.ts";
import { areaContextLabel, areaKindLabel } from "./area-result-label.ts";
import type { HomeArea } from "./home-area.ts";
import {
  geolocationErrorMessage,
  locateAreaFromPmtiles,
} from "./locate-area.ts";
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
  allowLocate = true,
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
  allowLocate?: boolean;
  onChoose: (area: HomeArea) => void;
  onSkip: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const locateRequest = useRef(0);
  const locateAbort = useRef<AbortController | null>(null);
  const { u } = useSearch({ from: "__root__" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset locate state whenever the dialog opens or closes
  useEffect(() => {
    locateRequest.current += 1;
    locateAbort.current?.abort();
    locateAbort.current = null;
    setLocating(false);
    setLocateError(null);
    return () => {
      locateRequest.current += 1;
      locateAbort.current?.abort();
      locateAbort.current = null;
    };
  }, [open]);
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

  const handleLocate = () => {
    if (!allowLocate || locating) return;
    setLocateError(null);
    if (!("geolocation" in navigator)) {
      setLocateError(
        geolocationErrorMessage(
          new Error("Geolocation is not supported by this browser."),
        ),
      );
      return;
    }
    if (!window.isSecureContext) {
      setLocateError(
        geolocationErrorMessage(
          new Error("Location requires a secure connection (HTTPS)."),
        ),
      );
      return;
    }
    locateAbort.current?.abort();
    const controller = new AbortController();
    locateAbort.current = controller;
    const request = ++locateRequest.current;
    setLocating(true);
    const isAbort = (failure: unknown) =>
      typeof failure === "object" &&
      failure !== null &&
      "name" in failure &&
      (failure as { name?: unknown }).name === "AbortError";
    const fail = (failure: unknown) => {
      if (request !== locateRequest.current || isAbort(failure)) return;
      setLocating(false);
      setLocateError(geolocationErrorMessage(failure));
    };
    try {
      navigator.geolocation.getCurrentPosition(
        async (position) => {
          if (request !== locateRequest.current) return;
          const coords = {
            longitude: position.coords.longitude,
            latitude: position.coords.latitude,
          };
          try {
            const resolution = await locateAreaFromPmtiles(coords, {
              pmtilesUrl: env.VITE_BOUNDARY_PMTILES_URL,
              currentUtilityId: u ?? DEFAULT_UTILITY_ID,
              signal: controller.signal,
            });
            if (request !== locateRequest.current) return;
            setLocating(false);
            if (resolution) {
              onChoose(resolution.homeArea);
              return;
            }
            setLocateError(
              "Could not find a Philippine barangay or city at your location.",
            );
          } catch (failure) {
            fail(failure);
          }
        },
        fail,
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
      );
    } catch (failure) {
      fail(failure);
    }
  };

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

        {allowLocate && (
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleLocate}
              disabled={locating}
              aria-busy={locating}
              aria-label={
                locating ? "Finding your location" : "Use my location"
              }
              className="h-11 w-full cursor-pointer sm:h-10"
            >
              {locating ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <Locate aria-hidden="true" />
              )}
              {locating ? "Finding your location…" : "Use my location"}
            </Button>
            {locateError && (
              <Alert variant="destructive" className="w-auto">
                <AlertDescription>{locateError}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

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
