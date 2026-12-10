import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  ciEventSchema,
  type CiEvent,
  type GitHubReceipt,
} from "../github/webhooks.ts";

export interface EventFilters {
  owner: string;
  repo: string;
  workflowId?: number;
  runId?: number;
  attempt?: number;
  pullRequestNumber?: number;
  conclusion?: string;
}

export interface Subscription {
  id: string;
  userId: number;
  grantId: string;
  event: CiEvent["name"];
  repositoryId: number;
  args: EventFilters;
  url: string;
  secret: string;
  oldKey?: { secret: string; expires: number };
  expires: number;
}

interface DeliveryRow {
  event_id: string;
  subscription_id: string;
  attempts: number;
  payload: string;
}

interface EncryptedRow {
  secret_value: Uint8Array;
}

const RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_ATTEMPTS = 5;
const MAX_ACTIVE_PER_USER = 50;

export class EventStore {
  readonly #db: DatabaseSync;
  readonly #key: Buffer;

  constructor(path: string, encryptionKey: Buffer) {
    if (encryptionKey.byteLength !== 32)
      throw new Error("Event storage requires a 32-byte key.");
    this.#key = Buffer.from(encryptionKey);
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS ci_event_receipts (
        event_id TEXT PRIMARY KEY,
        delivery_id TEXT NOT NULL UNIQUE,
        repo_id INTEGER NOT NULL,
        run_id INTEGER NOT NULL,
        attempt INTEGER NOT NULL,
        name TEXT NOT NULL,
        installation_id INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ci_receipt_run
        ON ci_event_receipts (repo_id, run_id, attempt, name);

      CREATE TABLE IF NOT EXISTS ci_event_subscriptions (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        repo_id INTEGER NOT NULL,
        event TEXT NOT NULL,
        workflow_id INTEGER,
        run_id INTEGER,
        attempt INTEGER,
        pull_request_number INTEGER,
        conclusion TEXT,
        expires INTEGER NOT NULL,
        secret_value BLOB NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ci_subscription_repo
        ON ci_event_subscriptions (repo_id, event, expires);

      CREATE TABLE IF NOT EXISTS ci_event_deliveries (
        event_id TEXT NOT NULL REFERENCES ci_event_receipts(event_id) ON DELETE CASCADE,
        subscription_id TEXT NOT NULL REFERENCES ci_event_subscriptions(id) ON DELETE CASCADE,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, subscription_id)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ci_delivery_next ON ci_event_deliveries (next_at);

      CREATE TABLE IF NOT EXISTS ci_event_callback_receipts (
        event_id TEXT NOT NULL REFERENCES ci_event_receipts(event_id) ON DELETE CASCADE,
        subscription_id TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        http_status INTEGER NOT NULL,
        observed_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        PRIMARY KEY (event_id, subscription_id)
      ) STRICT;

      CREATE INDEX IF NOT EXISTS ci_callback_receipt_owner
        ON ci_event_callback_receipts (event_id, user_id);

    `);
    this.#addFilterColumns();
  }

  #addFilterColumns() {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const columns = this.#db
        .prepare("PRAGMA table_info(ci_event_subscriptions)")
        .all();
      if (!columns.some(({ name }) => name === "pull_request_number")) {
        this.#db.exec(
          "ALTER TABLE ci_event_subscriptions ADD COLUMN pull_request_number INTEGER",
        );
      }
      if (!columns.some(({ name }) => name === "conclusion")) {
        this.#db.exec(
          "ALTER TABLE ci_event_subscriptions ADD COLUMN conclusion TEXT",
        );
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  record(receipt: GitHubReceipt, now: number): boolean {
    const { installationId, deliveryId, event } = receipt;
    const { repositoryId, workflowId, runId, attempt } = event.data;
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const { changes } = this.#db
        .prepare(
          `
        INSERT OR IGNORE INTO ci_event_receipts
          (event_id, delivery_id, repo_id, run_id, attempt, name, installation_id, received_at, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        )
        .run(
          event.eventId,
          deliveryId,
          repositoryId,
          runId,
          attempt,
          event.name,
          installationId,
          Date.parse(receipt.receivedAt),
          JSON.stringify(event),
        );

      if (changes === 0) {
        this.#db.exec("COMMIT");
        return false;
      }

      if (event.name === "ci.run.completed") {
        this.#db
          .prepare(
            `
          DELETE FROM ci_event_deliveries WHERE event_id IN (
            SELECT event_id FROM ci_event_receipts
              WHERE repo_id = ? AND run_id = ? AND attempt = ? AND name = 'ci.run.started'
          )
        `,
          )
          .run(repositoryId, runId, attempt);
      }

      const alreadyCompleted =
        event.name === "ci.run.started" &&
        this.#db
          .prepare(
            `
        SELECT 1 FROM ci_event_receipts WHERE repo_id = ? AND run_id = ? AND attempt = ?
          AND name = 'ci.run.completed' LIMIT 1
      `,
          )
          .get(repositoryId, runId, attempt);

      if (!alreadyCompleted) {
        this.#db
          .prepare(
            `
          INSERT INTO ci_event_deliveries (event_id, subscription_id, next_at)
          SELECT ?, id, ? FROM ci_event_subscriptions WHERE repo_id = ? AND event = ? AND expires > ?
            AND (workflow_id IS NULL OR workflow_id = ?)
            AND (run_id IS NULL OR run_id = ?)
            AND (attempt IS NULL OR attempt = ?)
            AND (conclusion IS NULL OR conclusion = ?)
            AND (pull_request_number IS NULL OR EXISTS (
              SELECT 1 FROM json_each(?) WHERE value = pull_request_number
            ))
        `,
          )
          .run(
            event.eventId,
            now,
            repositoryId,
            event.name,
            now,
            workflowId,
            runId,
            attempt,
            event.data.conclusion,
            JSON.stringify(event.data.pullRequestNumbers ?? []),
          );
      }

      this.#db.exec("COMMIT");
      return true;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  subscription(id: string): Subscription | undefined {
    const row = this.#db
      .prepare("SELECT secret_value FROM ci_event_subscriptions WHERE id = ?")
      .get(id) as EncryptedRow | undefined;
    if (!row) return undefined;

    const bytes = Buffer.from(row.secret_value);
    const iv = bytes.subarray(0, 12);
    const tag = bytes.subarray(12, 28);
    const decipher = createDecipheriv("aes-256-gcm", this.#key, iv);
    decipher.setAAD(Buffer.from(`ci-event:${id}`));
    decipher.setAuthTag(tag);
    const text = Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(text) as Subscription;
  }

  setSubscription(subscription: Subscription, now: number): boolean {
    const { id, userId, repositoryId, event, expires, args } = subscription;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(Buffer.from(`ci-event:${id}`));
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(subscription)),
      cipher.final(),
    ]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    const { changes } = this.#db
      .prepare(
        `
      INSERT INTO ci_event_subscriptions
        (id, user_id, repo_id, event, workflow_id, run_id, attempt, pull_request_number, conclusion, expires, secret_value)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE
        EXISTS (SELECT 1 FROM ci_event_subscriptions WHERE id = ?)
        OR (SELECT count(*) FROM ci_event_subscriptions WHERE user_id = ? AND expires > ?) < ?
      ON CONFLICT(id) DO UPDATE SET
        repo_id = excluded.repo_id, expires = excluded.expires, secret_value = excluded.secret_value
    `,
      )
      .run(
        id,
        userId,
        repositoryId,
        event,
        args.workflowId ?? null,
        args.runId ?? null,
        args.attempt ?? null,
        args.pullRequestNumber ?? null,
        args.conclusion ?? null,
        expires,
        value,
        id,
        userId,
        now,
        MAX_ACTIVE_PER_USER,
      );
    return changes === 1;
  }

  deleteSubscription(id: string) {
    this.#db.prepare("DELETE FROM ci_event_subscriptions WHERE id = ?").run(id);
  }

  claim(
    now: number,
  ): { subscriptionId: string; event: CiEvent; attempt: number } | undefined {
    const row = this.#db
      .prepare(
        `
      UPDATE ci_event_deliveries SET attempts = attempts + 1,
        next_at = ? + min(60000, 1000 << attempts)
      WHERE (event_id, subscription_id) = (
        SELECT deliveries.event_id, deliveries.subscription_id
        FROM ci_event_deliveries deliveries
        JOIN ci_event_subscriptions subscriptions ON subscriptions.id = deliveries.subscription_id
        WHERE deliveries.next_at <= ? AND deliveries.attempts < ? AND subscriptions.expires > ?
        ORDER BY deliveries.next_at, deliveries.event_id
        LIMIT 1
      ) RETURNING *, (SELECT payload FROM ci_event_receipts WHERE event_id = ci_event_deliveries.event_id) AS payload
    `,
      )
      .get(now, now, MAX_ATTEMPTS, now) as DeliveryRow | undefined;
    return (
      row && {
        subscriptionId: row.subscription_id,
        event: ciEventSchema.parse(JSON.parse(row.payload)),
        attempt: row.attempts,
      }
    );
  }

  hasDelivery(eventId: string, subscriptionId: string) {
    return (
      this.#db
        .prepare(
          "SELECT 1 FROM ci_event_deliveries WHERE event_id = ? AND subscription_id = ?",
        )
        .get(eventId, subscriptionId) !== undefined
    );
  }

  recordCallbackStatus(
    eventId: string,
    subscription: Subscription,
    status: number,
    now: number,
  ) {
    this.#db
      .prepare(
        `
      INSERT INTO ci_event_callback_receipts
        (event_id, subscription_id, user_id, http_status, observed_at, attempts)
      SELECT event_id, subscription_id, ?, ?, ?, attempts FROM ci_event_deliveries
        WHERE event_id = ? AND subscription_id = ?
      ON CONFLICT (event_id, subscription_id) DO UPDATE SET
        http_status = excluded.http_status, observed_at = excluded.observed_at,
        attempts = excluded.attempts
    `,
      )
      .run(subscription.userId, status, now, eventId, subscription.id);
  }

  getReceipt(eventId: string, repositoryId: number, userId: number) {
    const source = this.#db
      .prepare(
        `
      SELECT payload, delivery_id, received_at FROM ci_event_receipts
      WHERE event_id = ? AND repo_id = ?
    `,
      )
      .get(eventId, repositoryId) as
      | {
          payload: string;
          delivery_id: string;
          received_at: number;
        }
      | undefined;
    if (!source) return undefined;

    const deliveryRows = this.#db
      .prepare(
        `
      SELECT http_status, observed_at, attempts FROM ci_event_callback_receipts
      WHERE event_id = ? AND user_id = ? ORDER BY observed_at LIMIT 50
    `,
      )
      .all(eventId, userId) as {
      http_status: number;
      observed_at: number;
      attempts: number;
    }[];
    return {
      event: ciEventSchema.parse(JSON.parse(source.payload)),
      githubDeliveryId: source.delivery_id,
      receivedAt: new Date(source.received_at).toISOString(),
      callbacks: deliveryRows.map((row) => ({
        accepted: row.http_status >= 200 && row.http_status < 300,
        status: row.http_status,
        observedAt: new Date(row.observed_at).toISOString(),
        attempts: row.attempts,
      })),
    };
  }

  settle(eventId: string, subscriptionId: string) {
    this.#db
      .prepare(
        "DELETE FROM ci_event_deliveries WHERE event_id = ? AND subscription_id = ?",
      )
      .run(eventId, subscriptionId);
  }

  prune(now: number) {
    this.#db
      .prepare("DELETE FROM ci_event_subscriptions WHERE expires <= ?")
      .run(now);
    this.#db
      .prepare("DELETE FROM ci_event_receipts WHERE received_at <= ?")
      .run(now - RETENTION_MS);
    this.#db
      .prepare(
        "DELETE FROM ci_event_deliveries WHERE attempts >= ? AND next_at <= ?",
      )
      .run(MAX_ATTEMPTS, now);
  }

  close() {
    this.#db.close();
  }
}
