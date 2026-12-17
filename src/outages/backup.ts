import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { AwsClient } from "aws4fetch";
import type { env } from "../env.ts";
import { PHT_OFFSET_MS, startOfDayPht } from "./periods.ts";

const HOUR_MS = 60 * 60 * 1000;
const BACKUP_HOUR_PHT = 3;

/** The next 03:00 PHT strictly after `now`. */
export function nextBackupAt(now: Date): Date {
  const at = startOfDayPht(now) + BACKUP_HOUR_PHT * HOUR_MS;
  return new Date(at > now.getTime() ? at : at + 24 * HOUR_MS);
}

export function backupKey(now: Date): string {
  const day = new Date(now.getTime() + PHT_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
  return `beacon-${day}.db.gz`;
}

export type Upload = (
  key: string,
  body: Uint8Array<ArrayBuffer>,
) => Promise<void>;

/** Never throws: a failed night is logged and the next night tries again. */
export async function runBackup(
  file: string,
  upload: Upload,
  now = new Date(),
): Promise<void> {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "beacon-backup-"));
    const copy = join(dir, "copy.db");
    // backup() copies a consistent snapshot while the poller keeps writing.
    const source = new DatabaseSync(file, { readOnly: true });
    try {
      await backup(source, copy);
    } finally {
      source.close();
    }
    const key = backupKey(now);
    await upload(key, gzipSync(await readFile(copy)));
    console.info(`[backup] uploaded ${key}`);
  } catch (error) {
    console.error("[backup] failed, will retry at the next run", error);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

type S3Config = Pick<
  typeof env,
  | "BACKUP_S3_ENDPOINT"
  | "BACKUP_S3_BUCKET"
  | "BACKUP_S3_REGION"
  | "BACKUP_S3_ACCESS_KEY_ID"
  | "BACKUP_S3_SECRET_ACCESS_KEY"
>;

export function s3Upload(config: S3Config): Upload | undefined {
  const endpoint = config.BACKUP_S3_ENDPOINT;
  const bucket = config.BACKUP_S3_BUCKET;
  const accessKeyId = config.BACKUP_S3_ACCESS_KEY_ID;
  const secretAccessKey = config.BACKUP_S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return;
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    region: config.BACKUP_S3_REGION,
    service: "s3",
  });
  return async (key, body) => {
    const url = `${endpoint.replace(/\/+$/, "")}/${bucket}/${key}`;
    const response = await client.fetch(url, {
      method: "PUT",
      body,
      // A hung connection must not block every later night.
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (!response.ok) {
      const text = (await response.text().catch(() => "")).slice(0, 200);
      throw new Error(`Backup upload failed: HTTP ${response.status} ${text}`);
    }
  };
}

const SETTINGS = [
  "SQLITE_FILE",
  "BACKUP_S3_ENDPOINT",
  "BACKUP_S3_BUCKET",
  "BACKUP_S3_ACCESS_KEY_ID",
  "BACKUP_S3_SECRET_ACCESS_KEY",
] as const;

/** Starts the nightly timer; the returned stop waits for a run in flight. */
export function startNightlyBackup(
  config: Pick<typeof env, "SQLITE_FILE"> & S3Config,
  upload = s3Upload(config),
): () => Promise<void> {
  const file = config.SQLITE_FILE;
  if (!file || !upload) {
    const missing = SETTINGS.filter((name) => !config[name]);
    if (missing.length < SETTINGS.length) {
      console.warn(`[backup] off, missing: ${missing.join(", ")}`);
    } else {
      console.info("[backup] off (no SQLITE_FILE or BACKUP_S3_* settings)");
    }
    return async () => {};
  }
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  let lastTarget = 0;
  const schedule = () => {
    if (stopped) return;
    // A timer can fire a few ms early; starting from the last target plus a
    // margin keeps it from picking the same 03:00 slot twice.
    const from = Math.max(Date.now(), lastTarget ? lastTarget + 1000 : 0);
    const target = nextBackupAt(new Date(from)).getTime();
    lastTarget = target;
    timer = setTimeout(() => {
      running = runBackup(file, upload).finally(() => {
        running = undefined;
        schedule();
      });
    }, target - Date.now());
    timer.unref();
  };
  schedule();
  console.info(
    `[backup] on: next run ${new Date(lastTarget).toISOString()}, bucket ${config.BACKUP_S3_BUCKET}`,
  );
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
