import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MOCK_ID_BASE } from "./generate.ts";

/** What an existing database file holds, read without opening it as a Beacon store (no WAL switch, no schema). */
export function existingAdvisories(file: string): {
  real: boolean;
  mock: boolean;
} {
  if (!existsSync(file)) return { real: false, mock: false };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db
      .prepare(
        "SELECT COALESCE(SUM(id < ?), 0) AS real, COALESCE(SUM(id >= ?), 0) AS mock FROM advisories",
      )
      .get(MOCK_ID_BASE, MOCK_ID_BASE) as { real: number; mock: number };
    return { real: row.real > 0, mock: row.mock > 0 };
  } catch (error) {
    // Only a missing table means "empty"; a locked or corrupt file must not pass.
    if (error instanceof Error && /no such table/i.test(error.message)) {
      return { real: false, mock: false };
    }
    throw error;
  } finally {
    db.close();
  }
}
