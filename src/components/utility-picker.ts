import type { UtilityConfig } from "#/outages/utilities.ts";

export type UtilityPickerItem = Pick<
  UtilityConfig,
  "id" | "shortName" | "name"
>;

export function nextUtilitySearch(
  prev: Record<string, unknown>,
  next: string,
): Record<string, unknown> {
  const { v: _v, f: _f, b: _b, scope: _scope, ...rest } = prev;
  return { ...rest, u: next, scope: undefined };
}

export function filterUtilities<T extends UtilityPickerItem>(
  utilities: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...utilities];
  const ranked = utilities.flatMap((utility) => {
    const shortName = utility.shortName.toLowerCase();
    const name = utility.name.toLowerCase();
    const id = utility.id.toLowerCase();
    if (!shortName.includes(q) && !name.includes(q) && !id.includes(q))
      return [];
    const rank = shortName === q ? 0 : shortName.startsWith(q) ? 1 : 2;
    return [{ utility, rank }];
  });
  return ranked.sort((a, b) => a.rank - b.rank).map((item) => item.utility);
}
