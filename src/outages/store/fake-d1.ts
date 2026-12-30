import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { D1Executor, D1Statement } from "./d1-store.ts";

const migrationsDir = new URL("../../../migrations/", import.meta.url);
const migrationSql = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, migrationsDir), "utf8"))
  .join("\n");

type SqlValue = string | number | null | Uint8Array;

export interface FakeD1 {
  executor: D1Executor;
  sqlite: DatabaseSync;
  statements: D1Statement[];
  batches: D1Statement[][];
}

export function fakeD1(): FakeD1 {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migrationSql);
  const statements: D1Statement[] = [];
  const batches: D1Statement[][] = [];
  const values = (stmt: D1Statement) => (stmt.params ?? []) as SqlValue[];
  const executor: D1Executor = {
    async query<T>(stmt: D1Statement): Promise<T[]> {
      statements.push(stmt);
      return sqlite.prepare(stmt.sql).all(...values(stmt)) as unknown as T[];
    },
    async batch(stmts: readonly D1Statement[]): Promise<void> {
      batches.push([...stmts]);
      statements.push(...stmts);
      sqlite.exec("BEGIN");
      try {
        for (const stmt of stmts) {
          sqlite.prepare(stmt.sql).run(...values(stmt));
        }
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { executor, sqlite, statements, batches };
}
