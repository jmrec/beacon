export interface AliasSuggestionInput {
  area: string;
  mentions: readonly string[];
  feeder?: string | null;
  repoUrl?: string;
}

const DEFAULT_REPO_URL = "https://github.com/jmrec/beacon";

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** GitHub issue link pre-filled with the notice and an aliases.json template. */
export function buildAliasSuggestionUrl(input: AliasSuggestionInput): string {
  const repoUrl = (input.repoUrl ?? DEFAULT_REPO_URL).replace(/\/+$/, "");
  const area = input.area.trim();
  const mentions = [
    ...new Set(input.mentions.map((m) => m.trim()).filter(Boolean)),
  ];
  const feeder = input.feeder?.trim();
  const focus = mentions[0] ?? (truncate(area, 60) || "area");
  const title = `Add alias: ${focus}`;

  const template: Record<string, string> = {};
  if (mentions.length > 0) {
    for (const mention of mentions) {
      template[`<municipality>|${mention}`] = "<pcode>";
    }
  } else {
    template["<municipality>|<mention>"] = "<pcode>";
  }

  const lines = [
    "The area resolver held these names for review.",
    "",
    `Notice: ${area || "(none)"}`,
    ...(feeder ? [`Feeder: ${feeder}`] : []),
    "",
    "Unread/held mentions:",
    ...(mentions.length > 0
      ? mentions.map((mention) => `- ${mention}`)
      : ["- (none)"]),
    "",
    "Add the matching entries to `src/outages/areas/aliases.json`:",
    "",
    "```json",
    JSON.stringify(template, null, 2),
    "```",
    "",
    `Edit aliases.json directly: ${repoUrl}/edit/main/src/outages/areas/aliases.json`,
  ];

  const params = new URLSearchParams({
    labels: "alias",
    title,
    body: lines.join("\n"),
  });
  return `${repoUrl}/issues/new?${params.toString()}`;
}
