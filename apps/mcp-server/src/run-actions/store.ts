import type { DatabaseSync } from "node:sqlite";
import {
  boundRunActionSchema,
  type BoundRunAction,
  type RunActionPreview,
  type RunActionReceipt,
} from "@daggler/ci-contracts";

import { ApprovalStore, APPROVAL_RETENTION_MS } from "../approvals/store.ts";
import { openDatabase } from "../db.ts";

type RerunTarget = Extract<BoundRunAction, { action: "rerun" }>;

export class RunActionStore {
  readonly #db: DatabaseSync;
  readonly #approvals: ApprovalStore<BoundRunAction>;

  constructor(path: string) {
    this.#db = openDatabase(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS ci_run_rerun_claims (
        repository_id INTEGER NOT NULL,
        run_id INTEGER NOT NULL,
        attempt INTEGER NOT NULL,
        approval_id TEXT NOT NULL,
        claimed_at INTEGER NOT NULL,
        PRIMARY KEY (repository_id, run_id, attempt)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ci_run_rerun_claims_at
        ON ci_run_rerun_claims (claimed_at);
    `);
    this.#approvals = new ApprovalStore(this.#db, "run", (target) =>
      boundRunActionSchema.parse(target),
    );
  }

  create(
    userId: number,
    clientId: string,
    target: BoundRunAction,
    now: number,
  ) {
    this.#db
      .prepare("DELETE FROM ci_run_rerun_claims WHERE claimed_at <= ?")
      .run(now - APPROVAL_RETENTION_MS);
    const { approvalId, approvalToken, expires } = this.#approvals.create(
      userId,
      clientId,
      target,
      now,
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
    return this.#approvals.consume(token, userId, clientId, now);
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
    this.#approvals.saveReceipt(receipt.approvalId, receipt);
  }

  close() {
    this.#db.close();
  }
}
