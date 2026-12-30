import { useNavigate, useSearch } from "@tanstack/react-router";
import { CalendarDays, ChevronDown, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "#/components/ui/button.tsx";
import { Calendar } from "#/components/ui/calendar.tsx";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "#/components/ui/field.tsx";
import { Input } from "#/components/ui/input.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "#/components/ui/popover.tsx";
import { Separator } from "#/components/ui/separator.tsx";
import { ToggleGroup, ToggleGroupItem } from "#/components/ui/toggle-group.tsx";
import { cn } from "#/lib/utils.ts";
import {
  getPhtDateString,
  RANGE_PRESETS,
  type RangePresetId,
  type RangeSearch,
  rangePresetFor,
  rangePresetSearch,
} from "#/outages/outage-range.ts";
import {
  type DraftRange,
  draftAfterClick,
  draftToSearch,
  formatCustomRangeLabel,
  isoToLocalDate,
  localDateToIso,
  rangeDraftError,
  rangeLabel,
} from "./date-range-display.ts";

export interface DateRangePickerProps {
  value: RangeSearch;
  onChange: (next: RangeSearch) => void;
}

/**
 * Seed the draft from the committed search: a preset becomes concrete dates so
 * the calendar and inputs show what is currently active. "All time" has no
 * dates, and a missing bound defaults to today when the range is open.
 */
function seedDraft(value: RangeSearch, today: string): DraftRange {
  if (value.range === "all") return {};
  const from = value.from ?? (value.to === undefined ? today : undefined);
  const to = value.to ?? (value.from === undefined ? today : undefined);
  return { from, to };
}

/** Map the draft strings to the range selected in the shadcn Calendar. */
function calendarSelection(
  draft: DraftRange,
): { from: Date; to?: Date } | undefined {
  const from = isoToLocalDate(draft.from);
  const to = isoToLocalDate(draft.to);
  if (!from && !to) return undefined;
  if (from && to) {
    return from.getTime() <= to.getTime()
      ? { from, to }
      : { from: to, to: from };
  }
  if (from) return { from };
  return to ? { from: to, to } : undefined;
}

/**
 * Button that opens a date-range picker: six presets for one-click ranges, a
 * shadcn Calendar (react-day-picker) for visual range selection, and two
 * native date inputs for exact or open-ended bounds.
 * Presets and Apply commit immediately; the calendar and inputs edit a draft
 * and only change the URL when Apply is pressed.
 */
export function DateRangePicker({ value, onChange }: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftRange>({});
  const startId = useId();
  const endId = useId();
  const errorId = useId();

  const today = getPhtDateString();
  const activePreset = rangePresetFor(value);
  const triggerLabel = rangeLabel(value);
  const draftError = rangeDraftError(draft);
  const invalid = draftError !== null;
  const draftSummary =
    draft.from || draft.to
      ? formatCustomRangeLabel(draft.from, draft.to)
      : null;
  const anchorDate = isoToLocalDate(
    seedDraft(value, today).from ?? seedDraft(value, today).to ?? today,
  );

  const handleOpenChange = (next: boolean) => {
    if (next) setDraft(seedDraft(value, today));
    setOpen(next);
  };

  const handleDayClick = (day: Date) => {
    setDraft((previous) => draftAfterClick(previous, localDateToIso(day)));
  };

  const applyPreset = (id: RangePresetId) => {
    onChange(rangePresetSearch(id));
    setOpen(false);
  };

  const applyCustom = () => {
    if (draftError) return;
    const search = draftToSearch(draft);
    const preset = rangePresetFor(search);
    onChange(preset ? rangePresetSearch(preset) : search);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Date range: ${triggerLabel}`}
        >
          <CalendarDays aria-hidden="true" data-icon="inline-start" />
          <span className="max-w-[10rem] truncate">{triggerLabel}</span>
          <ChevronDown
            aria-hidden="true"
            data-icon="inline-end"
            className={cn("transition-transform", open && "rotate-180")}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        collisionPadding={8}
        aria-label="Choose date range"
        className="flex max-h-[min(85vh,36rem)] w-[min(22rem,calc(100vw-1rem))] flex-col gap-3 overflow-y-auto"
      >
        <FieldSet className="m-0 gap-2 border-0 p-0">
          <FieldLegend variant="label" className="mb-0">
            Presets
          </FieldLegend>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={2}
            value={activePreset ?? ""}
            onValueChange={(next) => {
              const chosen = (next || activePreset) as RangePresetId | null;
              if (chosen) applyPreset(chosen);
            }}
            aria-label="Date range presets"
            className="w-full flex-wrap"
          >
            {RANGE_PRESETS.map((preset) => (
              <ToggleGroupItem key={preset.id} value={preset.id}>
                {preset.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>

        <Separator />

        <FieldSet className="m-0 gap-2 border-0 p-0">
          <FieldLegend variant="label" className="mb-0">
            Custom range
          </FieldLegend>
          <FieldGroup className="grid grid-cols-2 gap-2">
            <Field data-invalid={invalid || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor={startId}>Start</FieldLabel>
                {draft.from && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Clear start date"
                    onClick={() =>
                      setDraft((previous) => ({ ...previous, from: undefined }))
                    }
                  >
                    <X aria-hidden="true" data-icon="inline-start" />
                  </Button>
                )}
              </div>
              <Input
                id={startId}
                type="date"
                value={draft.from ?? ""}
                max={draft.to}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    from: event.target.value || undefined,
                  }))
                }
              />
            </Field>
            <Field data-invalid={invalid || undefined}>
              <div className="flex items-center justify-between gap-2">
                <FieldLabel htmlFor={endId}>End</FieldLabel>
                {draft.to && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Clear end date"
                    onClick={() =>
                      setDraft((previous) => ({ ...previous, to: undefined }))
                    }
                  >
                    <X aria-hidden="true" data-icon="inline-start" />
                  </Button>
                )}
              </div>
              <Input
                id={endId}
                type="date"
                value={draft.to ?? ""}
                min={draft.from}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                onChange={(event) =>
                  setDraft((previous) => ({
                    ...previous,
                    to: event.target.value || undefined,
                  }))
                }
              />
            </Field>
          </FieldGroup>
          {draftError && <FieldError id={errorId}>{draftError}</FieldError>}
        </FieldSet>

        <Separator />

        <Calendar
          mode="range"
          weekStartsOn={0}
          showOutsideDays={false}
          defaultMonth={anchorDate}
          selected={calendarSelection(draft)}
          onDayClick={handleDayClick}
          className="w-full"
        />

        <Separator />

        <div className="flex flex-col gap-2">
          {draftError ? (
            <p className="sr-only">Fix the date range to apply.</p>
          ) : draftSummary ? (
            <p aria-live="polite" className="text-xs text-muted-foreground">
              Selected:{" "}
              <span className="font-medium text-foreground">
                {draftSummary}
              </span>
            </p>
          ) : (
            <p aria-live="polite" className="text-xs text-muted-foreground">
              No dates chosen — Apply resets to Today.
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="link"
              size="sm"
              className="px-0"
              onClick={() => setDraft({})}
              disabled={!draft.from && !draft.to}
            >
              Clear dates
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={applyCustom}
              disabled={invalid}
            >
              Apply range
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Header placement: navigate with the chosen range while keeping the rest of
 * the search (utility, scope, map selection) intact. */
export function DateRangePickerNav() {
  const search = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  const applyRange = (next: RangeSearch) => {
    void navigate({
      to: ".",
      search: (previous) => ({
        ...previous,
        from: next.from,
        to: next.to,
        range: next.range,
      }),
    });
  };
  const value: RangeSearch = {
    from: search.from,
    to: search.to,
    range: search.range,
  };
  return <DateRangePicker value={value} onChange={applyRange} />;
}

export default DateRangePicker;
