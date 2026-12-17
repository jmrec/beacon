import type { SavedResolution } from "../store/types.ts";
import { type Aliases, stripParens } from "./matcher.ts";
import { normalizePlace } from "./text.ts";

export interface PendingAlias {
  /** The aliases.json entry: `municipality|words`. */
  key: string;
  pcode: string;
  barangay: string;
  municipality: string;
  mention: string;
  /** Saved answers that used it. */
  count: number;
}

/** Barangays the AI placed from words the matcher does not read yet, most used first. */
export function pendingAliases(
  saved: readonly SavedResolution[],
  aliases: Aliases,
): PendingAlias[] {
  const pending = new Map<string, PendingAlias>();
  for (const { resolution } of saved) {
    for (const municipality of resolution.municipalities) {
      if (municipality.scope.kind !== "included") continue;
      for (const b of municipality.scope.barangays) {
        if (!b.pcode || !b.mention) continue;
        const key = `${normalizePlace(stripParens(municipality.name))}|${normalizePlace(b.mention)}`;
        if (aliases[key] === b.pcode) continue;
        const known = pending.get(`${key}|${b.pcode}`);
        if (known) known.count += 1;
        else {
          pending.set(`${key}|${b.pcode}`, {
            key,
            pcode: b.pcode,
            barangay: b.name,
            municipality: municipality.name,
            mention: b.mention,
            count: 1,
          });
        }
      }
    }
  }
  return [...pending.values()].sort(
    (a, b) => b.count - a.count || a.key.localeCompare(b.key),
  );
}
