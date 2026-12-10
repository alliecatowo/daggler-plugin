import {
  runWorkflowOriginSchema,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  applyWorkflowEdit,
  createWorkflowDiff,
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
  type WorkflowEditCommand,
  type WorkflowInspection,
} from "@daggler/workflow";

type Owner = string | number;

export type DraftDocument = {
  id: string;
  path: string;
  revision: number;
  source: string;
  inspection: WorkflowInspection;
  diff: string;
  origin?: RunWorkflowOrigin;
};

type DraftRow = {
  draft_id: string;
  path: string;
  revision: number;
  base: string;
  source: string;
  origin: string | null;
};

export type DraftEdit = {
  draftId: string;
  operationId: string;
  expectedRevision: number;
  commands: WorkflowEditCommand[];
};

type DraftOperationRow = {
  request_hash: string;
  revision: number;
  changed: number;
};

type DraftEditResult =
  | {
      ok: true;
      document: DraftDocument;
      changed: boolean;
      replayed: boolean;
      resultingRevision: number;
    }
  | Extract<ReturnType<typeof applyWorkflowEdit>, { ok: false }>
  | { ok: false; code: "NOT_FOUND" | "OPERATION_CONFLICT"; message: string };

function fingerprint({ expectedRevision, commands }: DraftEdit) {
  const body = JSON.stringify(
    { expectedRevision, commands },
    (_, value: unknown) => {
      if (value === null || typeof value !== "object" || Array.isArray(value))
        return value;
      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        ),
      );
    },
  );
  return createHash("sha256").update(body).digest("hex");
}

export class WorkflowDraftStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    if (databasePath !== ":memory:") {
      mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(databasePath, { timeout: 5000 });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS workflow_drafts (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        path TEXT NOT NULL,
        head_revision INTEGER NOT NULL CHECK (head_revision >= 0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workflow_draft_revisions (
        draft_id TEXT NOT NULL REFERENCES workflow_drafts(id),
        revision INTEGER NOT NULL CHECK (revision >= 0),
        source TEXT NOT NULL,
        PRIMARY KEY(draft_id, revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workflow_draft_origins (
        draft_id TEXT PRIMARY KEY REFERENCES workflow_drafts(id),
        origin TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS workflow_draft_operations (
        draft_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        revision INTEGER NOT NULL,
        changed INTEGER NOT NULL CHECK (changed IN (0, 1)),
        PRIMARY KEY(draft_id, operation_id),
        FOREIGN KEY(draft_id, revision) REFERENCES workflow_draft_revisions(draft_id, revision)
      ) STRICT;
    `);
  }

  close() {
    this.db.close();
  }

  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private snapshot(owner: Owner, id: string) {
    return this.db
      .prepare(
        `
      SELECT draft.id AS draft_id, draft.path, current.revision, current.source, base.source AS base, github.origin
      FROM workflow_drafts draft
      JOIN workflow_draft_revisions current ON current.draft_id = draft.id AND current.revision = draft.head_revision
      JOIN workflow_draft_revisions base ON base.draft_id = draft.id AND base.revision = 0
      LEFT JOIN workflow_draft_origins github ON github.draft_id = draft.id
      WHERE draft.id = ? AND draft.owner = ?
    `,
      )
      .get(id, String(owner)) as DraftRow | undefined;
  }

  private document({
    draft_id,
    path,
    revision,
    source,
    base,
    origin,
  }: DraftRow): DraftDocument {
    return {
      id: draft_id,
      path,
      revision,
      source,
      inspection: inspectWorkflow(source),
      diff: createWorkflowDiff(base, source, path),
      ...(origin && {
        origin: runWorkflowOriginSchema.parse(JSON.parse(origin)),
      }),
    };
  }

  get(owner: Owner, id: string) {
    const row = this.snapshot(owner, id);
    return row ? this.document(row) : undefined;
  }

  create(
    owner: Owner,
    path: string,
    source: string,
    origin?: RunWorkflowOrigin,
  ) {
    if (Buffer.byteLength(source) > MAX_WORKFLOW_SOURCE_LENGTH)
      return undefined;
    const inspection = inspectWorkflow(source);
    if (inspection.kind !== "workflow") return undefined;
    const id = randomUUID();
    this.transaction(() => {
      this.db
        .prepare(
          `
        INSERT INTO workflow_drafts (id, owner, path, head_revision) VALUES (?, ?, ?, 0)
      `,
        )
        .run(id, String(owner), path);
      this.db
        .prepare(
          `
        INSERT INTO workflow_draft_revisions (draft_id, revision, source) VALUES (?, 0, ?)
      `,
        )
        .run(id, source);
      if (origin) {
        this.db
          .prepare(
            "INSERT INTO workflow_draft_origins (draft_id, origin) VALUES (?, ?)",
          )
          .run(id, JSON.stringify(origin));
      }
    });
    return {
      id,
      path,
      source,
      inspection,
      revision: 0,
      diff: "",
      ...(origin && { origin }),
    } satisfies DraftDocument;
  }

  apply(owner: Owner, edit: DraftEdit): DraftEditResult {
    const requestHash = fingerprint(edit);
    const result = this.transaction(() => {
      const row = this.snapshot(owner, edit.draftId);
      if (!row)
        return {
          ok: false,
          code: "NOT_FOUND",
          message: "Workflow draft not found.",
        } as const;

      const operation = this.db
        .prepare(
          `
        SELECT request_hash, revision, changed FROM workflow_draft_operations
        WHERE draft_id = ? AND operation_id = ?
      `,
        )
        .get(row.draft_id, edit.operationId) as DraftOperationRow | undefined;

      if (operation) {
        if (operation.request_hash !== requestHash) {
          return {
            ok: false,
            code: "OPERATION_CONFLICT",
            message:
              "This operation ID has already been used with a different edit.",
          } as const;
        }
        return {
          ok: true,
          row,
          resultingRevision: operation.revision,
          changed: Boolean(operation.changed),
          replayed: true,
        } as const;
      }

      const applied = applyWorkflowEdit(row, edit);
      if (!applied.ok) return applied;
      if (Buffer.byteLength(applied.source) > MAX_WORKFLOW_SOURCE_LENGTH) {
        return {
          ok: false,
          code: "VALIDATION_FAILED",
          message: "The edit would exceed the workflow size limit.",
        } as const;
      }

      if (applied.changed) {
        this.db
          .prepare(
            `
          INSERT INTO workflow_draft_revisions (draft_id, revision, source)
          VALUES (?, ?, ?)
        `,
          )
          .run(row.draft_id, applied.revision, applied.source);
        this.db
          .prepare(
            `
          UPDATE workflow_drafts SET head_revision = ? WHERE id = ?
        `,
          )
          .run(applied.revision, row.draft_id);
      }
      this.db
        .prepare(
          `
        INSERT INTO workflow_draft_operations (draft_id, operation_id, request_hash, revision, changed)
        VALUES (?, ?, ?, ?, ?)
      `,
        )
        .run(
          row.draft_id,
          edit.operationId,
          requestHash,
          applied.revision,
          Number(applied.changed),
        );
      return {
        ok: true,
        row: { ...row, source: applied.source, revision: applied.revision },
        resultingRevision: applied.revision,
        changed: applied.changed,
        replayed: false,
      } as const;
    });

    if (!result.ok) return result;
    const { row, ...operation } = result;
    return { ...operation, document: this.document(row) };
  }
}
