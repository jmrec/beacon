import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { GoldenEditor } from "#/components/GoldenEditor.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "#/components/ui/tabs.tsx";
import { buildAliasSuggestionUrl } from "#/outages/areas/alias-pr.ts";
import type { Gazetteer } from "#/outages/areas/matcher.ts";
import {
  deleteGoldenRecord,
  getGoldenRecords,
  getResolverGazetteer,
  getResolverLlm,
  inspectResolver,
  saveGoldenRecord,
  tryResolver,
} from "#/outages/resolver-dev.functions.ts";
import type {
  InspectedNotice,
  TryReport,
} from "#/outages/resolver-inspector.ts";
import type { OutagePeriod } from "#/outages/types.ts";
import type { AreaResolution } from "#/resolver/area-types.ts";
import type { GoldenRecord } from "#/resolver/golden.ts";

const EMPTY: AreaResolution = { municipalities: [], unresolved: [] };
const GOLDEN_QUERY = ["dev", "resolver", "golden"] as const;

export const Route = createFileRoute("/dev/resolver")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: ResolverDevPage,
});

const input =
  "h-9 rounded-lg border border-(--line) bg-(--chip-bg) px-2 text-sm";

interface Draft {
  text: string;
  feeder: string;
}

function ResolverDevPage() {
  const [tab, setTab] = useState("notices");
  const [draft, setDraft] = useState<Draft>({ text: "", feeder: "" });

  return (
    <main
      id="main-content"
      className="page-wrap flex flex-col gap-6 px-4 py-10"
    >
      <h1 className="display-title text-4xl font-bold">Area resolver</h1>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="notices">Stored notices</TabsTrigger>
          <TabsTrigger value="playground">Playground</TabsTrigger>
        </TabsList>
        <TabsContent value="notices">
          <Notices
            onTry={({ advisory }) => {
              setDraft({
                text: advisory.area,
                feeder: advisory.feeder ?? advisory.feederRaw,
              });
              setTab("playground");
            }}
          />
        </TabsContent>
        <TabsContent value="playground">
          <Playground draft={draft} onDraft={setDraft} />
        </TabsContent>
      </Tabs>
    </main>
  );
}

function Notices({ onTry }: { onTry: (notice: InspectedNotice) => void }) {
  const [period, setPeriod] = useState<OutagePeriod>("today");
  const [unreadOnly, setUnreadOnly] = useState(true);
  const [uncheckedOnly, setUncheckedOnly] = useState(false);
  const [reviewOnly, setReviewOnly] = useState(false);
  const inspect = useServerFn(inspectResolver);
  const report = useQuery({
    queryKey: ["dev", "resolver", period],
    queryFn: () => inspect({ data: { period } }),
  });
  const goldenFn = useServerFn(getGoldenRecords);
  const golden = useQuery({
    queryKey: GOLDEN_QUERY,
    queryFn: () => goldenFn(),
  });
  const gazetteerFn = useServerFn(getResolverGazetteer);
  const gazetteer = useQuery({
    queryKey: ["dev", "resolver", "gazetteer"],
    queryFn: () => gazetteerFn(),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const records = golden.data ?? {};
  const all = (report.data?.notices ?? []).filter((n) => !unreadOnly || n.task);
  const checked = all.filter((n) => records[n.key]).length;
  const notices = all.filter(
    (n) =>
      (!uncheckedOnly || !records[n.key]) &&
      (!reviewOnly || n.heldForReview.length > 0),
  );

  return (
    <div className="flex flex-col gap-4 pt-2">
      <div className="flex items-center gap-4 text-sm">
        <select
          aria-label="Period"
          value={period}
          onChange={(e) => setPeriod(e.target.value as OutagePeriod)}
          className={input}
        >
          <option value="today">Today</option>
          <option value="this_week">This week</option>
          <option value="last_week">Last week</option>
        </select>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => setUnreadOnly(e.target.checked)}
          />
          Only notices the rules can't fully read
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={uncheckedOnly}
            onChange={(e) => setUncheckedOnly(e.target.checked)}
          />
          Only unchecked
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={reviewOnly}
            onChange={(e) => setReviewOnly(e.target.checked)}
          />
          Pending review
        </label>
        <span className="text-(--sea-ink-soft)">
          {notices.length} shown · {checked}/{all.length} checked ·{" "}
          {Object.keys(records).length} golden records in all
        </span>
      </div>
      {report.isLoading && <p className="text-sm">Loading…</p>}
      {report.isError && <p role="alert">{String(report.error)}</p>}
      {notices.map((notice) => (
        <Notice
          key={`${notice.advisory.kind}-${notice.advisory.id}`}
          notice={notice}
          golden={records[notice.key]}
          gazetteer={gazetteer.data}
          onTry={() => onTry(notice)}
        />
      ))}
    </div>
  );
}

function Notice({
  notice,
  golden,
  gazetteer,
  onTry,
}: {
  notice: InspectedNotice;
  golden: GoldenRecord | undefined;
  gazetteer: Gazetteer | undefined;
  onTry: () => void;
}) {
  const { advisory, rules, saved, merged } = notice;
  const [editing, setEditing] = useState(false);
  const queryClient = useQueryClient();
  const saveFn = useServerFn(saveGoldenRecord);
  const deleteFn = useServerFn(deleteGoldenRecord);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: GOLDEN_QUERY });
    setEditing(false);
  };
  const save = useMutation({
    mutationFn: (value: {
      expected: AreaResolution;
      edited: boolean;
      note: string;
    }) =>
      saveFn({
        data: {
          text: advisory.area,
          feeder: advisory.feeder ?? (advisory.feederRaw || undefined),
          kind: advisory.kind,
          outageId: advisory.id,
          expected: value.expected,
          // A re-save of an accepted record stays accepted only if untouched.
          edited: value.edited || (golden?.edited ?? false),
          note: value.note,
        },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => deleteFn({ data: { key: notice.key } }),
    onSuccess: refresh,
  });
  const shown = merged ?? rules?.resolution ?? EMPTY;

  return (
    <article className="island-shell flex flex-col gap-3 rounded-xl p-4">
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">
          {advisory.kind} #{advisory.id}
        </span>
        <Badge variant="outline">{advisory.feeder ?? advisory.feederRaw}</Badge>
        <Badge>placed by {notice.placedBy}</Badge>
        {notice.heldForReview.length > 0 && (
          <Badge variant="secondary">
            Needs review ({notice.heldForReview.length}):{" "}
            {notice.heldForReview.join(", ")}
          </Badge>
        )}
        {golden && (
          <Badge variant="secondary">
            golden · {golden.edited ? "fixed" : "accepted"}
          </Badge>
        )}
        <button
          type="button"
          onClick={() => setEditing(!editing)}
          className="ml-auto font-semibold underline"
        >
          {golden ? "Edit golden" : "Check answer"}
        </button>
        <button
          type="button"
          onClick={onTry}
          className="font-semibold underline"
        >
          Try in playground
        </button>
        {(notice.heldForReview.length > 0 ||
          (notice.rules?.unread.length ?? 0) > 0) && (
          <a
            href={buildAliasSuggestionUrl({
              area: advisory.area,
              mentions: [
                ...new Set([
                  ...notice.heldForReview,
                  ...(notice.rules?.unread ?? []),
                ]),
              ],
              feeder: advisory.feeder ?? advisory.feederRaw,
            })}
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline"
          >
            Suggest alias
          </a>
        )}
      </header>
      <p className="text-sm">{advisory.area}</p>
      <Chips label="Unread" items={rules?.unread ?? []} />
      {editing && (
        <GoldenEditor
          initial={golden?.expected ?? shown}
          initialNote={golden?.note}
          gazetteer={gazetteer}
          saving={save.isPending || remove.isPending}
          error={
            save.error || remove.error
              ? String(save.error ?? remove.error)
              : undefined
          }
          onSave={(value) => save.mutate(value)}
          onCancel={() => setEditing(false)}
          onDelete={golden ? () => remove.mutate() : undefined}
        />
      )}
      {golden && !editing && (
        <Step title={`Golden answer${golden.note ? ` · ${golden.note}` : ""}`}>
          <Resolution value={golden.expected} />
        </Step>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-semibold">
          Steps
        </summary>
        <div className="grid gap-4 pt-3 lg:grid-cols-3">
          <Step title="Rules">
            {rules ? (
              <Resolution value={rules.resolution} />
            ) : (
              "Not tried: feeder not in mapping."
            )}
          </Step>
          <Step
            title={
              saved ? `Saved AI answer · ${saved.model}` : "Saved AI answer"
            }
          >
            {saved ? <Resolution value={saved.resolution} /> : "None."}
          </Step>
          <Step title="Merged">
            {merged ? <Resolution value={merged} /> : "—"}
          </Step>
        </div>
      </details>
    </article>
  );
}

function Playground({
  draft,
  onDraft,
}: {
  draft: Draft;
  onDraft: (draft: Draft) => void;
}) {
  const [model, setModel] = useState("");
  const llmFn = useServerFn(getResolverLlm);
  const llm = useQuery({
    queryKey: ["dev", "resolver", "llm"],
    queryFn: () => llmFn(),
  });
  const tryFn = useServerFn(tryResolver);
  const run = useMutation({
    mutationFn: (ask: boolean) => tryFn({ data: { ...draft, ask, model } }),
  });
  const disabled = !draft.text.trim() || run.isPending;

  return (
    <div className="flex flex-col gap-3 pt-2">
      <textarea
        aria-label="Area text"
        rows={4}
        value={draft.text}
        onChange={(e) => onDraft({ ...draft, text: e.target.value })}
        className="rounded-lg border border-(--line) bg-(--chip-bg) p-2 text-sm"
      />
      <div className="flex flex-wrap items-center gap-3">
        <input
          aria-label="Feeder"
          placeholder="Feeder"
          value={draft.feeder}
          onChange={(e) => onDraft({ ...draft, feeder: e.target.value })}
          className={input}
        />
        <input
          aria-label="Model"
          placeholder={llm.data?.model ?? "Model"}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className={`${input} w-64`}
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => run.mutate(false)}
          className={`${input} font-semibold disabled:opacity-50`}
        >
          Run rules
        </button>
        <button
          type="button"
          disabled={disabled || !llm.data?.enabled}
          onClick={() => run.mutate(true)}
          className={`${input} font-semibold disabled:opacity-50`}
        >
          Rules + ask AI
        </button>
        {run.isPending && <span className="text-sm">Running…</span>}
      </div>
      {run.isError && <p role="alert">{String(run.error)}</p>}
      {run.data && <TryResult report={run.data} />}
    </div>
  );
}

function TryResult({ report }: { report: TryReport }) {
  const { rules, task, ai } = report;
  return (
    <div className="flex flex-col gap-3">
      <Chips
        label="Sent to AI"
        items={task?.unread ?? (task ? ["whole text"] : [])}
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Step title="Rules">
          {rules ? (
            <Resolution value={rules.resolution} />
          ) : (
            "Not tried: feeder not in mapping."
          )}
        </Step>
        {ai && !ai.ok && (
          <Step title={`AI failed · ${ai.model}`}>{ai.error}</Step>
        )}
        {ai?.ok && (
          <>
            <Step
              title={`After checks · ${ai.model} · ${ai.metrics.tokens} tokens · $${ai.metrics.cost.toFixed(5)} · ${(ai.durationMs / 1000).toFixed(1)}s`}
            >
              {ai.heldForReview.length > 0 && (
                <Badge variant="secondary">
                  Needs review ({ai.heldForReview.length}):{" "}
                  {ai.heldForReview.join(", ")}
                </Badge>
              )}
              <Resolution value={ai.checked} />
            </Step>
            <Step title="Merged">
              <Resolution value={ai.merged} />
            </Step>
          </>
        )}
      </div>
    </div>
  );
}

function Step({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-(--line) p-3 text-sm">
      <h3 className="text-xs font-bold uppercase text-(--sea-ink-soft)">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Chips({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
      {label}:
      {items.map((item) => (
        <Badge key={item} variant="outline">
          {item}
        </Badge>
      ))}
    </div>
  );
}

function Resolution({ value }: { value: AreaResolution }) {
  return (
    <div className="flex flex-col gap-1">
      {value.municipalities.map((m) => (
        <div key={m.id}>
          <b>{m.name}</b> {m.scope.kind}
          {"barangays" in m.scope && (
            <ul className="ml-4 list-disc">
              {m.scope.barangays.map((b) => (
                <li key={b.id}>
                  {b.name} · {b.scope.kind}
                  {"areas" in b.scope && `: ${b.scope.areas.join(", ")}`} ·{" "}
                  {b.confidence}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <Chips label="Unresolved" items={value.unresolved} />
    </div>
  );
}
