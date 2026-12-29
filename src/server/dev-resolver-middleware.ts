import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { parseGoldenRecord } from "../resolver/golden.ts";
import {
  deleteGolden,
  listGolden,
  saveGolden,
} from "../resolver/golden-files.ts";

const GOLDEN_PATH = "/__beacon/dev/resolver/golden";

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : null);
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

/**
 * Vite Node middleware for the dev-only resolver page. Workers cannot touch
 * local files, so golden record I/O stays in Vite's Node process and is only
 * wired up while serving (`pnpm dev`), never in production builds.
 */
export function devResolverMiddleware(): Plugin {
  return {
    name: "beacon:dev-resolver",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname !== GOLDEN_PATH) {
          next();
          return;
        }
        try {
          if (req.method === "GET") {
            const records = await listGolden();
            sendJson(
              res,
              200,
              Object.fromEntries(records.map((record) => [record.key, record])),
            );
            return;
          }
          if (req.method === "POST") {
            const record = parseGoldenRecord(await readJson(req));
            await saveGolden(record);
            sendJson(res, 200, record);
            return;
          }
          if (req.method === "DELETE") {
            const key = url.searchParams.get("key") ?? "";
            if (!/^[0-9a-f]{64}$/.test(key)) {
              sendJson(res, 400, { error: "invalid key" });
              return;
            }
            await deleteGolden(key);
            sendJson(res, 200, { ok: true });
            return;
          }
          sendJson(res, 405, { error: "method not allowed" });
        } catch (error) {
          sendJson(res, 500, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
  };
}
