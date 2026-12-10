import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  boundRunActionSchema,
  type BoundRunAction,
  type RunActionPreview,
  type RunActionReceipt,
} from "@daggler/ci-contracts";

interface ApprovalRow {
  approval_id: string;
  target: string;
  expires: number;
}

type RerunTarget = Extract<BoundRunAction, { action: "rerun" }>;

const PREVIEW_TTL_MS = 2 * 60 * 1_000;
const RECORD_RETENTION_MS = 31 * 24 * 60 * 60 * 1_000;
const MAX_PENDING_PER_USER = 24;

export class RunActionStore {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS ci_run_approvals (
        token_hash TEXT PRIMARY KEY,
        approval_id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        client_id TEXT NOT NULL,
        target TEXT NOT NULL,
        expires INTEGER NOT NULL,
        consumed_at INTEGER,
        receipt TEXT
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ci_run_approvals_pending
        ON ci_run_approvals (user_id, expires);

      CREATE TABLE IF NOT EXISTS ci_run_rerun_claims (
        repository_id INTEGER NOT NULL,
        run_id INTEGER NOT NULL,
        attempt INTEGER NOT NULL,
        approval_id TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (repository_id, run_id, attempt)
      ) STRICT;
    `);
  }

  create(
    userId: number,
    clientId: string,
    target: BoundRunAction,
    now: number,
  ) {
    this.#prune(now);
    const expires = now + PREVIEW_TTL_MS;
    const approvalId = globalThis.crypto.randomUUID();
    const approvalToken = randomBytes(32).toString("base64url");
    const { changes } = this.#db
      .prepare(
        `
      INSERT INTO ci_run_approvals
        (token_hash, approval_id, user_id, client_id, target, expires)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE (
        SELECT count(*) FROM ci_run_approvals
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
        "Review or let some of your pending sandbox approvals expire before preparing another action.",
      );
    const preview: RunActionPreview = {
      kind: "github-run-action-preview",
      approvalId,
      expiresAt: new Date(expires).toISOString(),
      target,
    };
    return { preview, approvalToken };
  }

  consume(token: string, userId: number, clientId: string, now: number) {
    const row = this.#db
      .prepare(
        `
      UPDATE ci_run_approvals SET consumed_at = ?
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
        target: boundRunActionSchema.parse(JSON.parse(row.target)),
      }
    );
  }

  claimRerun(target: RerunTarget, approvalId: string, now: number): boolean {
    const { changes } = this.#db
      .prepare(
        `
      INSERT OR IGNORE INTO ci_run_rerun_claims
        (repository_id, run_id, attempt, approval_id, claimed_at)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(target.repositoryId, target.runId, target.attempt, approvalId, now);
    return changes === 1;
  }

  releaseRerun(target: RerunTarget, approvalId: string) {
    this.#db
      .prepare(
        `
      DELETE FROM ci_run_rerun_claims
      WHERE repository_id = ? AND run_id = ? AND attempt = ? AND approval_id = ?
    `,
      )
      .run(target.repositoryId, target.runId, target.attempt, approvalId);
  }

  saveReceipt(receipt: RunActionReceipt) {
    this.#db
      .prepare("UPDATE ci_run_approvals SET receipt = ? WHERE approval_id = ?")
      .run(JSON.stringify(receipt), receipt.approvalId);
  }

  #prune(now: number) {
    this.#db
      .prepare(
        "DELETE FROM ci_run_approvals WHERE consumed_at IS NULL AND expires <= ?",
      )
      .run(now);
    const cutoff = now - RECORD_RETENTION_MS;
    this.#db
      .prepare("DELETE FROM ci_run_approvals WHERE consumed_at <= ?")
      .run(cutoff);
    this.#db
      .prepare("DELETE FROM ci_run_rerun_claims WHERE claimed_at <= ?")
      .run(cutoff);
  }

  close() {
    this.#db.close();
  }
}

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
