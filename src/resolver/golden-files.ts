import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type GoldenRecord,
  GoldenRecordSchema,
  parseGoldenRecord,
} from "./golden.ts";

/** Golden records live in the repo, one JSON file per area key, so they are reviewed and versioned like code. */
export const GOLDEN_DIR = resolve("evals/golden");

const fileFor = (dir: string, key: string) =>
  join(dir, `${key.slice(0, 16)}.json`);

export async function listGolden(dir = GOLDEN_DIR): Promise<GoldenRecord[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const records = await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map(async (name) => {
        const raw = JSON.parse(await readFile(join(dir, name), "utf8"));
        try {
          return parseGoldenRecord(raw);
        } catch (error) {
          throw new Error(`${name}: ${(error as Error).message}`);
        }
      }),
  );
  return records;
}

export async function saveGolden(
  record: GoldenRecord,
  dir = GOLDEN_DIR,
): Promise<void> {
  const valid = GoldenRecordSchema.parse(record);
  await mkdir(dir, { recursive: true });
  await writeFile(
    fileFor(dir, valid.key),
    `${JSON.stringify(valid, null, 2)}\n`,
  );
}

export async function deleteGolden(
  key: string,
  dir = GOLDEN_DIR,
): Promise<void> {
  await rm(fileFor(dir, key), { force: true });
}
