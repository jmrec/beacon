import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupKey, nextBackupAt, runBackup } from "./backup.ts";

describe("nextBackupAt", () => {
  it("is today 03:00 PHT before 03:00", () => {
    // 02:00 PHT on 10 Dec = 18:00 UTC on 9 Dec
    expect(nextBackupAt(new Date("2026-12-09T18:00:00Z")).toISOString()).toBe(
      "2026-12-09T19:00:00.000Z",
    );
  });

  it("is tomorrow 03:00 PHT at or after 03:00", () => {
    expect(nextBackupAt(new Date("2026-12-09T19:00:00Z")).toISOString()).toBe(
      "2026-12-10T19:00:00.000Z",
    );
    expect(nextBackupAt(new Date("2026-12-10T10:00:00Z")).toISOString()).toBe(
      "2026-12-10T19:00:00.000Z",
    );
  });

  it("crosses the UTC day: 23:00 PHT is 15:00 UTC", () => {
    expect(nextBackupAt(new Date("2026-12-09T15:00:00Z")).toISOString()).toBe(
      "2026-12-09T19:00:00.000Z",
    );
  });
});

describe("backupKey", () => {
  it("uses the PHT date", () => {
    expect(backupKey(new Date("2026-12-09T17:00:00Z"))).toBe(
      "beacon-2026-12-10.db.gz",
    );
  });
});

describe("runBackup", () => {
  let dir: string;
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function makeDb() {
    dir = await mkdtemp(join(tmpdir(), "backup-test-"));
    const file = join(dir, "beacon.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('hello')");
    return { file, db };
  }

  it("uploads a gzip of a valid database and removes the temp file", async () => {
    const { file, db } = await makeDb(); // left open: a writer is still connected
    const before = new Set(await readdir(tmpdir()));
    let uploaded: { key: string; body: Uint8Array } | undefined;
    await runBackup(
      file,
      async (key, body) => {
        uploaded = { key, body };
      },
      new Date("2026-12-09T19:00:00Z"),
    );
    db.close();

    expect(uploaded?.key).toBe("beacon-2026-12-10.db.gz");
    const copy = join(dir, "restored.db");
    await writeFile(copy, gunzipSync(uploaded?.body ?? new Uint8Array()));
    const restored = new DatabaseSync(copy);
    expect(restored.prepare("SELECT v FROM t").all()).toEqual([{ v: "hello" }]);
    restored.close();
    const leftover = (await readdir(tmpdir())).filter(
      (n) => n.startsWith("beacon-backup-") && !before.has(n),
    );
    expect(leftover).toEqual([]);
  });

  it("logs and does not throw when the upload fails", async () => {
    const { file, db } = await makeDb();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runBackup(file, async () => {
        throw new Error("network down");
      }),
    ).resolves.toBeUndefined();
    db.close();
    expect(error).toHaveBeenCalled();
  });

  it("logs and does not throw when the database is missing", async () => {
    dir = await mkdtemp(join(tmpdir(), "backup-test-"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const upload = vi.fn();
    await runBackup(join(dir, "missing.db"), upload);
    expect(upload).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
