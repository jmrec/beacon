import { useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "@tanstack/react-router";
import { Building2, MapPin, Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { listUptimeBarangays } from "#/outages/outage.functions.ts";
import { type AreaChoice, areaChoices, findAreas } from "./home-area.ts";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export default function HomeAreaDialog({
  open,
  onChoose,
  onSkip,
  changing = false,
  title,
  description,
  error,
  onCloseAutoFocus,
  utilityId,
}: {
  /** Shown inline, e.g. when saving the choice failed. */
  error?: string;
  onCloseAutoFocus?: (event: Event) => void;
  title?: string;
  description?: string;
  open: boolean;
  changing?: boolean;
  utilityId?: string;
  onChoose: (area: AreaChoice) => void;
  onSkip: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const onMap = useLocation({ select: (l) => l.pathname === "/map" });
  const searchUtilityId = useSearch({ from: "__root__", select: (s) => s.u });
  const activeUtilityId = utilityId ?? searchUtilityId;
  const barangays = useQuery({
    queryKey: ["uptime-barangays", activeUtilityId],
    queryFn: () =>
      listUptimeBarangays({ data: { utilityId: activeUtilityId } }),
    staleTime: 60 * 60 * 1000,
    enabled: open,
  });
  const choices = useMemo(
    () => areaChoices(barangays.data ?? []),
    [barangays.data],
  );
  const matches = useMemo(() => findAreas(choices, query), [choices, query]);
  const loading = barangays.isPending;
  const choose = (area: AreaChoice) =>
    onChoose({ ...area, utilityId: activeUtilityId });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onSkip();
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="top-[12dvh] translate-y-0 gap-4 sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>
            {title ??
              (changing
                ? "Change current area"
                : "Where do you want to start?")}
          </DialogTitle>
          <DialogDescription>
            {description ??
              "Pick your barangay or municipality. Beacon will open on it each time, with its outages. You can change it later from the header."}
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            id={id}
            type="search"
            autoComplete="off"
            aria-label="Search barangays and municipalities"
            disabled={loading}
            value={query}
            placeholder={
              loading
                ? "Loading areas…"
                : activeUtilityId === "beneco"
                  ? "Irisan, Bakun, La Trinidad…"
                  : "Search barangays or municipalities…"
            }
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) {
                e.preventDefault();
                choose(matches[0]);
              }
            }}
            className="h-11 w-full rounded-lg border bg-background pl-9 pr-3 text-base outline-none transition placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-wait disabled:opacity-60"
          />
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {barangays.isError && (
          <p className="text-sm text-destructive">
            Couldn't load the list of areas. You can skip for now and pick one
            from the map.
          </p>
        )}

        {query.trim() && !loading && (
          <div aria-live="polite" className="max-h-[45dvh] overflow-y-auto">
            {matches.length === 0 ? (
              <p className="px-1 py-2 text-sm text-muted-foreground">
                No barangay or municipality matches "{query.trim()}".
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {matches.map((area) => (
                  <li key={area.pcode}>
                    <button
                      type="button"
                      onClick={() => choose(area)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm transition hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                    >
                      {area.kind === "municipality" ? (
                        <Building2
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <MapPin
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {area.labels.primary}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {area.kind === "barangay"
                          ? area.labels.secondary
                          : /city/i.test(area.labels.primary)
                            ? "City"
                            : "Municipality"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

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
