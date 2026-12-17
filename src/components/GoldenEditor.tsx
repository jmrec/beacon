import { useMemo, useState } from "react";
import type { Gazetteer } from "#/outages/areas/matcher.ts";
import type { AreaResolution } from "#/resolver/area-types.ts";
import {
  type Draft,
  type DraftBarangay,
  type DraftMunicipality,
  fromDraft,
  toDraft,
} from "#/resolver/golden.ts";

const field =
  "h-8 rounded-md border border-(--line) bg-(--chip-bg) px-2 text-sm";
const button = `${field} font-semibold disabled:opacity-50`;
const KINDS = ["whole", "partial", "included", "excluded"] as const;

/**
 * Edit the answer a notice should get, starting from the one shown. Saves a
 * golden record; `edited` says whether anything was changed first.
 */
export function GoldenEditor({
  initial,
  gazetteer,
  initialNote,
  saving,
  error,
  onSave,
  onCancel,
  onDelete,
}: {
  initial: AreaResolution;
  gazetteer: Gazetteer | undefined;
  initialNote?: string;
  saving: boolean;
  error?: string;
  onSave: (value: {
    expected: AreaResolution;
    edited: boolean;
    note: string;
  }) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const start = useMemo(() => toDraft(initial), [initial]);
  const [draft, setDraft] = useState<Draft>(start);
  const [note, setNote] = useState(initialNote ?? "");
  const result = fromDraft(draft);
  const edited = JSON.stringify(draft) !== JSON.stringify(start);

  const setMunicipality = (index: number, next: DraftMunicipality | null) =>
    setDraft({
      ...draft,
      municipalities: draft.municipalities.flatMap((m, i) =>
        i !== index ? [m] : next ? [next] : [],
      ),
    });

  const unused = (gazetteer?.municipalities ?? []).filter(
    (g) => !draft.municipalities.some((m) => m.id === g.id),
  );

  return (
    <section
      aria-label="Golden record editor"
      className="flex flex-col gap-3 rounded-lg border-2 border-dashed border-(--line) p-3 text-sm"
    >
      {draft.municipalities.length === 0 && (
        <p className="text-(--sea-ink-soft)">No municipalities affected.</p>
      )}
      {draft.municipalities.map((m, i) => (
        <MunicipalityRow
          key={m.id}
          value={m}
          gazetteer={gazetteer}
          onChange={(next) => setMunicipality(i, next)}
        />
      ))}
      <AddSelect
        label="Add municipality"
        options={unused.map((g) => ({ id: g.id, name: g.name }))}
        onAdd={(id) => {
          const g = unused.find((x) => x.id === id);
          if (!g) return;
          setDraft({
            ...draft,
            municipalities: [
              ...draft.municipalities,
              {
                id: g.id,
                name: g.name,
                pcode: g.pcode,
                confidence: "high",
                kind: "included",
                barangays: [],
              },
            ],
          });
        }}
      />
      <label className="flex flex-col gap-1">
        <span className="text-xs font-bold uppercase text-(--sea-ink-soft)">
          Unresolved (separate with ;)
        </span>
        <input
          value={draft.unresolved}
          onChange={(e) => setDraft({ ...draft, unresolved: e.target.value })}
          className={field}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-xs font-bold uppercase text-(--sea-ink-soft)">
          Note (optional)
        </span>
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Why this answer, e.g. 'Km 4 is in Irisan, not Asin'"
          className={field}
        />
      </label>
      {!result.ok && (
        <ul className="list-disc pl-5 text-(--sea-ink-soft)">
          {result.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!result.ok || saving}
          onClick={() =>
            result.ok && onSave({ expected: result.value, edited, note })
          }
          className={button}
        >
          {saving
            ? "Saving…"
            : edited
              ? "Save fixed answer"
              : "Save as correct"}
        </button>
        <button type="button" onClick={onCancel} className={button}>
          Cancel
        </button>
        {edited && (
          <button
            type="button"
            onClick={() => setDraft(start)}
            className={button}
          >
            Undo changes
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            onClick={onDelete}
            className={`${button} ml-auto`}
          >
            Delete golden record
          </button>
        )}
      </div>
    </section>
  );
}

function MunicipalityRow({
  value: m,
  gazetteer,
  onChange,
}: {
  value: DraftMunicipality;
  gazetteer: Gazetteer | undefined;
  onChange: (next: DraftMunicipality | null) => void;
}) {
  const listed = m.kind === "included" || m.kind === "excluded";
  const known = gazetteer?.municipalities.find((g) => g.id === m.id);
  const unused = (known?.barangays ?? []).filter(
    (g) => !m.barangays.some((b) => b.id === g.id),
  );
  const setBarangay = (index: number, next: DraftBarangay | null) =>
    onChange({
      ...m,
      barangays: m.barangays.flatMap((b, i) =>
        i !== index ? [b] : next ? [next] : [],
      ),
    });

  return (
    <div className="flex flex-col gap-2 rounded-md bg-(--chip-bg)/40 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <b>{m.name}</b>
        <KindSelect
          label={`${m.name} scope`}
          value={m.kind}
          onChange={(kind) => onChange({ ...m, kind })}
        />
        <button
          type="button"
          onClick={() => onChange(null)}
          className={`${button} ml-auto`}
          aria-label={`Remove ${m.name}`}
        >
          Remove
        </button>
      </div>
      {listed && (
        <div className="ml-4 flex flex-col gap-1">
          {m.barangays.map((b, i) => (
            <div key={b.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-40">{b.name}</span>
              <KindSelect
                label={`${b.name} scope`}
                value={b.kind}
                onChange={(kind) => setBarangay(i, { ...b, kind })}
              />
              {(b.kind === "included" || b.kind === "excluded") && (
                <input
                  aria-label={`${b.name} sitios`}
                  placeholder="Sitios/puroks, comma-separated"
                  value={b.areas}
                  onChange={(e) =>
                    setBarangay(i, { ...b, areas: e.target.value })
                  }
                  className={`${field} min-w-64 flex-1`}
                />
              )}
              <button
                type="button"
                onClick={() => setBarangay(i, null)}
                className={button}
                aria-label={`Remove ${b.name}`}
              >
                ×
              </button>
            </div>
          ))}
          <AddSelect
            label={`Add barangay to ${m.name}`}
            options={unused.map((g) => ({ id: g.id, name: g.name }))}
            onAdd={(id) => {
              const g = unused.find((x) => x.id === id);
              if (!g) return;
              onChange({
                ...m,
                barangays: [
                  ...m.barangays,
                  {
                    id: g.id,
                    name: g.name,
                    pcode: g.pcode,
                    confidence: "high",
                    kind: "whole",
                    areas: "",
                  },
                ],
              });
            }}
          />
        </div>
      )}
    </div>
  );
}

function KindSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: DraftMunicipality["kind"];
  onChange: (kind: DraftMunicipality["kind"]) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as DraftMunicipality["kind"])}
      className={field}
    >
      {KINDS.map((k) => (
        <option key={k} value={k}>
          {k}
        </option>
      ))}
    </select>
  );
}

function AddSelect({
  label,
  options,
  onAdd,
}: {
  label: string;
  options: { id: number; name: string }[];
  onAdd: (id: number) => void;
}) {
  if (options.length === 0) return null;
  return (
    <select
      aria-label={label}
      value=""
      onChange={(e) => onAdd(Number(e.target.value))}
      className={`${field} w-fit`}
    >
      <option value="">{label}…</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
}
