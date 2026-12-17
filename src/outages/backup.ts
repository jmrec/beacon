import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { AwsClient } from "aws4fetch";
import { env } from "../env.ts";
import { startOfDayPht } from "./periods.ts";

const HOUR_MS = 60 * 60 * 1000;
const BACKUP_HOUR_PHT = 3;

/** The next 03:00 PHT strictly after `now`. */
export function nextBackupAt(now: Date): Date {
  const at = startOfDayPht(now) + BACKUP_HOUR_PHT * HOUR_MS;
  return new Date(at > now.getTime() ? at : at + 24 * HOUR_MS);
}

export function backupKey(now: Date): string {
  const day = new Date(now.getTime() + 8 * HOUR_MS).toISOString().slice(0, 10);
  return `beacon-${day}.db.gz`;
}

export type Upload = (key: string, body: Uint8Array) => Promise<void>;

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

function s3Upload(): Upload | undefined {
  const endpoint = env.BACKUP_S3_ENDPOINT;
  const bucket = env.BACKUP_S3_BUCKET;
  const accessKeyId = env.BACKUP_S3_ACCESS_KEY_ID;
  const secretAccessKey = env.BACKUP_S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return;
  const client = new AwsClient({
    accessKeyId,
    secretAccessKey,
    region: env.BACKUP_S3_REGION,
    service: "s3",
  });
  return async (key, body) => {
    const url = `${endpoint.replace(/\/+$/, "")}/${bucket}/${key}`;
    const response = await client.fetch(url, {
      method: "PUT",
      body: new Uint8Array(body),
    });
    if (!response.ok) {
      throw new Error(`Backup upload failed: HTTP ${response.status}`);
    }
  };
}

/** Starts the nightly timer; returns a stop function. */
export function startNightlyBackup(
  file: string | undefined,
  upload = s3Upload(),
): () => void {
  if (!file || !upload) {
    console.info(
      "[backup] off (needs SQLITE_FILE and the BACKUP_S3_* settings)",
    );
    return () => {};
  }
  let timer: NodeJS.Timeout;
  const schedule = () => {
    const delay = nextBackupAt(new Date()).getTime() - Date.now();
    timer = setTimeout(() => {
      void runBackup(file, upload).finally(schedule);
    }, delay);
    timer.unref();
  };
  schedule();
  return () => clearTimeout(timer);
}
