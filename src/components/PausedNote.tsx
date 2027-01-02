import { useLocation, useSearch } from "@tanstack/react-router";
import {
  getUtility,
  listActiveUtilities,
  listPolledUtilities,
  updatesPausedSince,
} from "#/outages/utilities.ts";

const dateText = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Manila",
  month: "long",
  day: "numeric",
  year: "numeric",
});

/** Null while the utility is still polled. */
export function pausedNoteText(utilityId: string): string | null {
  const since = updatesPausedSince(utilityId);
  const utility = getUtility(utilityId);
  if (!since || !utility) return null;
  return `${utility.shortName} updates paused since ${dateText.format(since)}. Past outages only.`;
}

/** The same note for views that cover every utility. */
export function pausedOverviewText(): string | null {
  const paused = listActiveUtilities().flatMap(
    (u) => updatesPausedSince(u.id) ?? [],
  );
  if (paused.length === 0) return null;
  const since = new Date(Math.min(...paused.map((d) => d.getTime())));
  const current = new Intl.ListFormat("en").format(
    listPolledUtilities().map((u) => u.shortName),
  );
  return [
    `Updates for ${paused.length} utilities paused since ${dateText.format(since)}. Past outages only.`,
    ...(current ? [`Still updating: ${current}.`] : []),
  ].join(" ");
}

/** Says which of these utilities Beacon no longer gets updates for. */
export function PausedNote({
  utilityIds,
  className = "",
}: {
  utilityIds: readonly string[];
  className?: string;
}) {
  return utilityIds.map((id) => {
    const text = pausedNoteText(id);
    return text ? (
      <p key={id} className={className}>
        {text}
      </p>
    ) : null;
  });
}

const ALL_UTILITIES_PAGES = ["/utilities"];
// The summary follows the saved areas, which carry their own notes.
const NO_BANNER_PAGES = ["/summary", "/about"];

/** Page-wide note for the utility being viewed. */
export function PausedBanner() {
  const { u, scope } = useSearch({ from: "__root__" });
  const path = useLocation({ select: (l) => l.pathname.replace(/\/$/, "") });
  if (
    NO_BANNER_PAGES.includes(path) ||
    path.startsWith("/dev") ||
    path.startsWith("/docs")
  )
    return null;
  const text =
    u && scope !== "national" && !ALL_UTILITIES_PAGES.includes(path)
      ? pausedNoteText(u)
      : pausedOverviewText();
  if (!text) return null;
  return (
    <aside
      aria-label="Updates paused"
      className="shrink-0 border-b border-(--line) bg-amber-500/15 text-(--sea-ink)"
    >
      <p className="page-wrap px-4 py-2 text-sm">{text}</p>
    </aside>
  );
}
