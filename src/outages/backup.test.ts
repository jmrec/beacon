import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backupKey,
  nextBackupAt,
  runBackup,
  s3Upload,
  startNightlyBackup,
} from "./backup.ts";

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
    // Autocheckpoint off, so the committed rows sit only in the WAL.
    db.exec("PRAGMA wal_autocheckpoint = 0");
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('hello')");
    return { file, db };
  }

  it("uploads a gzip of a valid database and removes the temp file", async () => {
    const { file, db } = await makeDb(); // left open: a writer is still connected
    db.exec("INSERT INTO t VALUES ('wal-only')");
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
    expect(restored.prepare("SELECT v FROM t").all()).toEqual([
      { v: "hello" },
      { v: "wal-only" },
    ]);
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

const config = {
  SQLITE_FILE: "/data/beacon.db",
  BACKUP_S3_ENDPOINT: "https://s3.example.com",
  BACKUP_S3_BUCKET: "bkt",
  BACKUP_S3_REGION: "auto",
  BACKUP_S3_ACCESS_KEY_ID: "id",
  BACKUP_S3_SECRET_ACCESS_KEY: "secret",
};

describe("s3Upload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("PUTs to the bucket path and throws with the response body on non-2xx", async () => {
    const fetchStub = vi.fn(
      async (_request: Request) =>
        new Response("<Error>AccessDenied</Error>", { status: 403 }),
    );
    vi.stubGlobal("fetch", fetchStub);
    const upload = s3Upload(config);
    await expect(upload?.("k.db.gz", new Uint8Array([1]))).rejects.toThrow(
      /403.*AccessDenied/,
    );
    const request = fetchStub.mock.calls[0]?.[0] as Request;
    expect(request.method).toBe("PUT");
    expect(request.url).toBe("https://s3.example.com/bkt/k.db.gz");
  });
});

describe("startNightlyBackup", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const slot = Date.parse("2026-12-09T19:00:00Z"); // 03:00 PHT on 10 Dec
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs at 03:00, reschedules, and an early fire does not run twice", async () => {
    vi.useFakeTimers({ now: slot - 60_000 });
    vi.spyOn(console, "info").mockImplementation(() => {});
    const calls: number[] = [];
    // A missing database makes runBackup fail fast; count via the upload stub instead.
    const dir = await mkdtemp(join(tmpdir(), "backup-test-"));
    const file = join(dir, "b.db");
    new DatabaseSync(file).close();
    const stop = startNightlyBackup(
      { ...config, SQLITE_FILE: file },
      async () => {
        calls.push(Date.now());
      },
    );
    // Fire 5 ms early, as setTimeout may.
    await vi.advanceTimersByTimeAsync(60_000 - 5);
    await vi.waitFor(() => expect(calls.length).toBe(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(DAY);
    await vi.waitFor(() => expect(calls.length).toBe(2));
    await stop();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(calls.length).toBe(2);
    await rm(dir, { recursive: true, force: true });
  });

  it("stop during a run waits for it and does not reschedule", async () => {
    vi.useFakeTimers({ now: slot - 1000 });
    vi.spyOn(console, "info").mockImplementation(() => {});
    const dir = await mkdtemp(join(tmpdir(), "backup-test-"));
    const file = join(dir, "b.db");
    new DatabaseSync(file).close();
    let release = () => {};
    let calls = 0;
    const stop = startNightlyBackup({ ...config, SQLITE_FILE: file }, () => {
      calls++;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(calls).toBe(1));
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);
    release();
    await stopping;
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(calls).toBe(1);
    await rm(dir, { recursive: true, force: true });
  });

  it("logs one info line when off and a warning naming missing settings", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const none = {
      SQLITE_FILE: undefined,
      BACKUP_S3_ENDPOINT: undefined,
      BACKUP_S3_BUCKET: undefined,
      BACKUP_S3_REGION: "auto",
      BACKUP_S3_ACCESS_KEY_ID: undefined,
      BACKUP_S3_SECRET_ACCESS_KEY: undefined,
    };
    await startNightlyBackup(none)();
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();

    await startNightlyBackup({ ...none, BACKUP_S3_BUCKET: "bkt" })();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("BACKUP_S3_SECRET_ACCESS_KEY");
    expect(message).not.toContain("BACKUP_S3_BUCKET");
  });

  it("logs an ON line with the next run and bucket", async () => {
    vi.useFakeTimers({ now: slot - 1000 });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await startNightlyBackup(config, async () => {})();
    expect(info).toHaveBeenCalledWith(
      "[backup] on: next run 2026-12-09T19:00:00.000Z, bucket bkt",
    );
  });
});
