import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(databasePath: string): DatabaseSync {
  if (databasePath !== ":memory:") {
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(databasePath, { timeout: 5_000 });
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
  `);
  if (databasePath !== ":memory:") {
    try {
      chmodSync(databasePath, 0o600);
    } catch {
      // Best-effort tightening on filesystems supporting POSIX modes.
    }
  }
  return db;
}

export function safeRollback(db: DatabaseSync): void {
  try {
    if (db.isTransaction) db.exec("ROLLBACK");
  } catch {
    // SQLite may already have rolled back automatically (e.g. SQLITE_FULL).
  }
}
