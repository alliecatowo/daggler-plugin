import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  assertAes256Key,
  sealJson,
  sha256Base64Url,
  unsealJson,
} from "../crypto.ts";
import { openDatabase, safeRollback } from "../db.ts";

export type ScopedGrant = {
  scopes?: string[];
  runPolicyFingerprint?: string;
  publishPolicyFingerprint?: string;
};

type Pending = ScopedGrant & {
  clientId: string;
  redirectUri: string;
  clientState?: string;
  codeChallenge: string;
  browserHash: string;
  upstreamVerifier?: string;
};

export type GrantReference = ScopedGrant & {
  clientId: string;
  connectionId: string;
};
type AuthorizationCode = GrantReference & {
  redirectUri: string;
  codeChallenge: string;
};
export type GitHubCredentials = {
  accessToken: string;
  accessExpiresAt?: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
};
export type LinkedAccount = GitHubCredentials & {
  userId: number;
  login: string;
};
export type RepositoryPreference = {
  repositoryId: number;
  owner: string;
  repo: string;
};
type Records = {
  client: OAuthClientInformationFull;
  pending: Pending;
  code: AuthorizationCode;
  usedCode: GrantReference;
  access: GrantReference;
  refresh: GrantReference;
  usedRefresh: GrantReference;
  connection: LinkedAccount | { reviewer: true; userId: null };
};

export function now() {
  return Math.floor(Date.now() / 1000);
}

export function digest(value: string) {
  return sha256Base64Url(value);
}

export function opaque() {
  return randomBytes(32).toString("base64url");
}

export class AuthStore {
  private readonly db: DatabaseSync;
  private readonly encryptionKey: Buffer;
  private lastCleanup = 0;

  constructor(path: string, encryptionKey: Buffer) {
    this.encryptionKey = assertAes256Key(encryptionKey);
    this.db = openDatabase(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_records (
        kind TEXT NOT NULL,
        lookup TEXT NOT NULL,
        expires INTEGER NOT NULL,
        payload BLOB NOT NULL,
        subject INTEGER,
        PRIMARY KEY (kind, lookup)
      );
      CREATE INDEX IF NOT EXISTS oauth_record_expiry ON oauth_records(expires);
      CREATE INDEX IF NOT EXISTS oauth_record_subject ON oauth_records(kind, subject);
      CREATE TABLE IF NOT EXISTS oauth_repository_preferences (
        connection_lookup TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'connection' CHECK (kind = 'connection'),
        payload BLOB NOT NULL,
        FOREIGN KEY (kind, connection_lookup) REFERENCES oauth_records(kind, lookup) ON DELETE CASCADE
      ) STRICT;
    `);
    this.cleanup();
  }

  close() {
    this.db.close();
  }

  private lookup(kind: keyof Records, key: string) {
    return digest(`${kind}:${key}`);
  }

  private seal(lookup: string, value: unknown) {
    return sealJson(this.encryptionKey, lookup, value);
  }

  private unseal<T>(lookup: string, payload: Uint8Array): T {
    return unsealJson<T>(this.encryptionKey, lookup, payload);
  }

  private cleanup() {
    this.db.prepare("DELETE FROM oauth_records WHERE expires <= ?").run(now());
    this.lastCleanup = now();
  }

  get<K extends keyof Records>(kind: K, key: string): Records[K] | undefined {
    const lookup = this.lookup(kind, key);
    const row = this.db
      .prepare(
        "SELECT payload FROM oauth_records WHERE kind = ? AND lookup = ? AND expires > ?",
      )
      .get(kind, lookup, now()) as { payload: Uint8Array } | undefined;
    return row && this.unseal<Records[K]>(lookup, row.payload);
  }

  set<K extends keyof Records>(
    kind: K,
    key: string,
    value: Records[K],
    expires: number,
  ) {
    if (now() - this.lastCleanup > 60) this.cleanup();
    const lookup = this.lookup(kind, key);
    const subject =
      kind === "connection" ? (value as Records["connection"]).userId : null;
    this.db
      .prepare(
        `
      INSERT INTO oauth_records (kind, lookup, expires, payload, subject)
      VALUES (?, ?, ?, ?, ?)
    `,
      )
      .run(kind, lookup, expires, this.seal(lookup, value), subject);
  }

  update<K extends keyof Records>(kind: K, key: string, value: Records[K]) {
    const lookup = this.lookup(kind, key);
    return (
      this.db
        .prepare(
          `
      UPDATE oauth_records SET payload = ? WHERE kind = ? AND lookup = ? AND expires > ?
    `,
        )
        .run(this.seal(lookup, value), kind, lookup, now()).changes === 1
    );
  }

  getWithExpiry<K extends keyof Records>(
    kind: K,
    key: string,
  ): { value: Records[K]; expires: number } | undefined {
    const lookup = this.lookup(kind, key);
    const row = this.db
      .prepare(
        "SELECT payload, expires FROM oauth_records WHERE kind = ? AND lookup = ? AND expires > ?",
      )
      .get(kind, lookup, now()) as
      { payload: Uint8Array; expires: number } | undefined;
    return (
      row && {
        value: this.unseal<Records[K]>(lookup, row.payload),
        expires: row.expires,
      }
    );
  }

  take<K extends keyof Records>(kind: K, key: string): Records[K] | undefined {
    const lookup = this.lookup(kind, key);
    const row = this.db
      .prepare(
        "DELETE FROM oauth_records WHERE kind = ? AND lookup = ? AND expires > ? RETURNING payload",
      )
      .get(kind, lookup, now()) as { payload: Uint8Array } | undefined;
    return row && this.unseal<Records[K]>(lookup, row.payload);
  }

  delete(kind: keyof Records, key: string) {
    this.db
      .prepare("DELETE FROM oauth_records WHERE kind = ? AND lookup = ?")
      .run(kind, this.lookup(kind, key));
  }

  deleteAccount(userId: number) {
    this.db
      .prepare(
        "DELETE FROM oauth_records WHERE kind = 'connection' AND subject = ?",
      )
      .run(userId);
  }

  getRepositoryPreference(connectionId: string) {
    const lookup = this.lookup("connection", connectionId);
    const row = this.db
      .prepare(
        `
        SELECT preference.payload
        FROM oauth_repository_preferences AS preference
        JOIN oauth_records AS connection
          ON connection.kind = preference.kind AND connection.lookup = preference.connection_lookup
        WHERE preference.connection_lookup = ? AND connection.expires > ?
      `,
      )
      .get(lookup, now()) as { payload: Uint8Array } | undefined;
    return (
      row &&
      this.unseal<RepositoryPreference>(
        `repository-preference:${lookup}`,
        row.payload,
      )
    );
  }

  setRepositoryPreference(
    connectionId: string,
    preference: RepositoryPreference | null,
  ) {
    const lookup = this.lookup("connection", connectionId);
    return this.transact(() => {
      if (!this.get("connection", connectionId)) return false;
      if (preference) {
        this.db
          .prepare(
            `
          INSERT INTO oauth_repository_preferences (connection_lookup, payload) VALUES (?, ?)
          ON CONFLICT (connection_lookup) DO UPDATE SET payload = excluded.payload
        `,
          )
          .run(
            lookup,
            this.seal(`repository-preference:${lookup}`, preference),
          );
      } else {
        this.db
          .prepare(
            "DELETE FROM oauth_repository_preferences WHERE connection_lookup = ?",
          )
          .run(lookup);
      }
      return true;
    });
  }

  transact<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      safeRollback(this.db);
      throw error;
    }
  }
}
