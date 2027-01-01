import { Link } from "@tanstack/react-router";
import { Check, Search } from "lucide-react";
import { useMemo, useState } from "react";
import type { UtilityConfig } from "#/outages/utilities.ts";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { filterUtilities } from "./utility-picker.ts";

export default function UtilityDialog({
  open,
  onOpenChange,
  utilities,
  activeId,
  onChoose,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  utilities: readonly UtilityConfig[];
  activeId: string;
  onChoose: (id: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = useMemo(
    () => filterUtilities(utilities, query),
    [utilities, query],
  );

  const close = () => {
    setQuery("");
    onOpenChange(false);
  };

  const choose = (next: string) => {
    setQuery("");
    onChoose(next);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setQuery("");
        onOpenChange(next);
      }}
    >
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="inset-0 top-0 left-0 flex h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-4 rounded-none border-0 p-4 sm:max-w-none sm:p-6"
      >
        <DialogHeader className="text-left">
          <DialogTitle>Choose utility</DialogTitle>
          <DialogDescription>
            Pick an electric cooperative or distribution utility to view its
            outages, or view all utilities nationwide.
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            autoComplete="off"
            aria-label="Search utilities"
            value={query}
            placeholder="Try: BENECO or MERALCO"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) {
                e.preventDefault();
                choose(matches[0].id);
              }
            }}
            className="h-11 w-full rounded-lg border bg-background pl-9 pr-3 text-base outline-none transition placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        <button
          type="button"
          onClick={() => choose("")}
          className="flex min-h-11 w-full shrink-0 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">All utilities</span>
            <span className="truncate text-xs text-muted-foreground">
              Nationwide outages
            </span>
          </span>
          {(activeId === "" || !activeId) && (
            <>
              <Check
                aria-hidden="true"
                className="size-4 shrink-0 text-foreground"
              />
              <span className="sr-only"> (current scope)</span>
            </>
          )}
        </button>

        {matches.length === 0 ? (
          <output
            aria-live="polite"
            className="min-h-0 flex-1 px-1 py-2 text-sm text-muted-foreground"
          >
            No utility matches "{query.trim()}".
          </output>
        ) : (
          <ul className="flex min-h-0 flex-1 touch-pan-y flex-col gap-0.5 overflow-y-auto">
            {matches.map((utility) => {
              const selected = utility.id === activeId;
              return (
                <li key={utility.id}>
                  <button
                    type="button"
                    onClick={() => choose(utility.id)}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-sm transition hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">
                        {utility.shortName}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {utility.name}
                      </span>
                    </span>
                    {selected && (
                      <>
                        <Check
                          aria-hidden="true"
                          className="size-4 shrink-0 text-foreground"
                        />
                        <span className="sr-only"> (current utility)</span>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={close}
            className="cursor-pointer"
          >
            Cancel
          </Button>
          <Button asChild variant="outline" className="cursor-pointer">
            <Link to="/utilities" onClick={close}>
              Browse all utilities →
            </Link>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
