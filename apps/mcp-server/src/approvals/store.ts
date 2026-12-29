import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "../crypto.ts";

interface ApprovalRow {
  approval_id: string;
  target: string;
  expires: number;
}

export const APPROVAL_RETENTION_MS = 31 * 24 * 60 * 60 * 1_000;
const PREVIEW_TTL_MS = 2 * 60 * 1_000;
const MAX_PENDING_PER_USER = 24;

export class ApprovalStore<Target> {
  private readonly db: DatabaseSync;
  private readonly table: "ci_run_approvals" | "ci_publish_approvals";
  private readonly parse: (value: unknown) => Target;

  constructor(
    db: DatabaseSync,
    kind: "run" | "publish",
    parse: (value: unknown) => Target,
  ) {
    this.db = db;
    this.parse = parse;
    this.table = kind === "run" ? "ci_run_approvals" : "ci_publish_approvals";
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${this.table} (
        token_hash TEXT PRIMARY KEY,
        approval_id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        client_id TEXT NOT NULL,
        target TEXT NOT NULL,
        expires INTEGER NOT NULL,
        consumed_at INTEGER,
        receipt TEXT
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ${this.table}_pending
        ON ${this.table} (user_id, expires);
      CREATE INDEX IF NOT EXISTS ${this.table}_retention
        ON ${this.table} (consumed_at);
    `);
  }

  create(userId: number, clientId: string, target: Target, now: number) {
    this.#prune(now);
    const expires = now + PREVIEW_TTL_MS;
    const approvalId = randomUUID();
    const approvalToken = randomBytes(32).toString("base64url");
    const { changes } = this.db
      .prepare(
        `
      INSERT INTO ${this.table}
        (token_hash, approval_id, user_id, client_id, target, expires)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE (
        SELECT count(*) FROM ${this.table}
        WHERE user_id = ? AND expires > ? AND consumed_at IS NULL
      ) < ?
    `,
      )
      .run(
        digest(approvalToken),
        approvalId,
        userId,
        clientId,
        JSON.stringify(target),
        expires,
        userId,
        now,
        MAX_PENDING_PER_USER,
      );
    if (changes !== 1)
      throw new Error(
        "Review or let some of your pending GitHub approvals expire before preparing another action.",
      );
    return { approvalId, approvalToken, expires, target };
  }

  consume(token: string, userId: number, clientId: string, now: number) {
    const row = this.db
      .prepare(
        `
      UPDATE ${this.table} SET consumed_at = ?
      WHERE token_hash = ? AND user_id = ? AND client_id = ?
        AND consumed_at IS NULL AND expires > ?
      RETURNING approval_id, target, expires
    `,
      )
      .get(now, digest(token), userId, clientId, now) as
      ApprovalRow | undefined;

    return (
      row && {
        approvalId: row.approval_id,
        expires: row.expires,
        target: this.parse(JSON.parse(row.target)),
      }
    );
  }

  saveReceipt(approvalId: string, receipt: unknown) {
    const serialized = JSON.stringify(receipt);
    const { changes } = this.db
      .prepare(
        `UPDATE ${this.table} SET receipt = ? WHERE approval_id = ? AND consumed_at IS NOT NULL`,
      )
      .run(serialized, approvalId);
    if (changes !== 1) {
      throw new Error(
        "Could not store approval receipt for an unconsumed approval.",
      );
    }
  }

  readReceipt(approvalId: string, userId: number, now = Date.now()): unknown {
    const entry = this.db
      .prepare(
        `SELECT receipt FROM ${this.table} WHERE approval_id = ? AND user_id = ? AND consumed_at > ?`,
      )
      .get(approvalId, userId, now - APPROVAL_RETENTION_MS);
    return typeof entry?.receipt === "string"
      ? JSON.parse(entry.receipt)
      : undefined;
  }

  #prune(now: number) {
    this.db
      .prepare(
        `DELETE FROM ${this.table} WHERE consumed_at IS NULL AND expires <= ?`,
      )
      .run(now);
    this.db
      .prepare(`DELETE FROM ${this.table} WHERE consumed_at <= ?`)
      .run(now - APPROVAL_RETENTION_MS);
  }
}

function digest(token: string) {
  return sha256Hex(token);
}
