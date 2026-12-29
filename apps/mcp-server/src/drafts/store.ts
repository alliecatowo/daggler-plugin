import {
  runWorkflowOriginSchema,
  repositoryWorkflowOriginSchema,
  type RepositoryWorkflowOrigin,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { openDatabase, safeRollback } from "../db.ts";
import {
  applyWorkflowEdit,
  BLANK_WORKFLOW,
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
  accepted?: true;
  origin?: RunWorkflowOrigin;
  fileOrigin?: RepositoryWorkflowOrigin;
};

function draftOrigin(origin: RunWorkflowOrigin | RepositoryWorkflowOrigin) {
  return "runId" in origin ? { origin } : { fileOrigin: origin };
}

type DraftRow = {
  draft_id: string;
  path: string;
  revision: number;
  base: string;
  source: string;
  origin: string | null;
  accepted: number;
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

export const MAX_DRAFTS_PER_OWNER = 200;
export const MAX_REVISIONS_PER_DRAFT = 200;

export class WorkflowDraftStore {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = openDatabase(databasePath);
    this.db.exec(`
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
      CREATE TABLE IF NOT EXISTS workflow_draft_acceptances (
        draft_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        PRIMARY KEY(draft_id, revision),
        FOREIGN KEY(draft_id, revision) REFERENCES workflow_draft_revisions(draft_id, revision)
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
      CREATE TABLE IF NOT EXISTS workflow_draft_creations (
        owner TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        draft_id TEXT NOT NULL REFERENCES workflow_drafts(id),
        PRIMARY KEY(owner, operation_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS workflow_drafts_owner
        ON workflow_drafts(owner);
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
      safeRollback(this.db);
      throw error;
    }
  }

  private snapshot(owner: Owner, id: string) {
    return this.db
      .prepare(
        `
      SELECT draft.id AS draft_id, draft.path, current.revision, current.source, base.source AS base, github.origin,
        review.revision IS NOT NULL AS accepted
      FROM workflow_drafts draft
      JOIN workflow_draft_revisions current ON current.draft_id = draft.id AND current.revision = draft.head_revision
      JOIN workflow_draft_revisions base ON base.draft_id = draft.id AND base.revision = 0
      LEFT JOIN workflow_draft_origins github ON github.draft_id = draft.id
      LEFT JOIN workflow_draft_acceptances review ON review.draft_id = draft.id AND review.revision = current.revision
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
    accepted,
  }: DraftRow): DraftDocument {
    const storedOrigin = origin ? JSON.parse(origin) : undefined;
    const file = repositoryWorkflowOriginSchema.safeParse(storedOrigin);
    return {
      id: draft_id,
      path,
      revision,
      source,
      inspection: inspectWorkflow(source),
      diff: createWorkflowDiff(base, source, path),
      ...(accepted && { accepted: true }),
      ...(file.success
        ? { fileOrigin: file.data }
        : origin && { origin: runWorkflowOriginSchema.parse(storedOrigin) }),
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
    origin?: RunWorkflowOrigin | RepositoryWorkflowOrigin,
  ) {
    if (Buffer.byteLength(source) > MAX_WORKFLOW_SOURCE_LENGTH)
      return undefined;
    const inspection = inspectWorkflow(source);
    if (inspection.kind !== "workflow") return undefined;
    return this.transaction(() => {
      const draft = this.insert(owner, path, source, inspection);
      if (origin) {
        this.db
          .prepare(
            "INSERT INTO workflow_draft_origins (draft_id, origin) VALUES (?, ?)",
          )
          .run(draft.id, JSON.stringify(origin));
      }
      return { ...draft, ...(origin && draftOrigin(origin)) };
    });
  }

  createWithOperation(
    owner: Owner,
    path: string,
    source: string,
    operationId: string,
    allowBlank: boolean,
  ) {
    if (Buffer.byteLength(source) > MAX_WORKFLOW_SOURCE_LENGTH) return;
    const inspection = inspectWorkflow(source);
    if (
      inspection.kind !== "workflow" &&
      !(allowBlank && source === BLANK_WORKFLOW)
    )
      return;
    return this.transaction(() => {
      const prior = this.db
        .prepare(
          "SELECT draft_id FROM workflow_draft_creations WHERE owner = ? AND operation_id = ?",
        )
        .get(String(owner), operationId) as { draft_id: string } | undefined;
      if (prior) {
        const row = this.snapshot(owner, prior.draft_id);
        if (!row || row.path !== path || row.base !== source)
          return { conflict: true } as const;
        return { document: this.document(row), replayed: true };
      }
      const document = this.insert(owner, path, source, inspection);
      this.db
        .prepare(
          "INSERT INTO workflow_draft_creations (owner, operation_id, draft_id) VALUES (?, ?, ?)",
        )
        .run(String(owner), operationId, document.id);
      return { document, replayed: false };
    });
  }

  private insert(
    owner: Owner,
    path: string,
    source: string,
    inspection: WorkflowInspection,
  ): DraftDocument {
    const count = (
      this.db
        .prepare(
          "SELECT count(*) AS count FROM workflow_drafts WHERE owner = ?",
        )
        .get(String(owner)) as { count: number }
    ).count;
    if (count >= MAX_DRAFTS_PER_OWNER) {
      throw new Error(
        `Draft limit reached (${MAX_DRAFTS_PER_OWNER} drafts per account).`,
      );
    }
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO workflow_drafts (id, owner, path, head_revision) VALUES (?, ?, ?, 0)",
      )
      .run(id, String(owner), path);
    this.db
      .prepare(
        "INSERT INTO workflow_draft_revisions (draft_id, revision, source) VALUES (?, 0, ?)",
      )
      .run(id, source);
    return {
      id,
      path,
      source,
      inspection,
      revision: 0,
      diff: "",
    };
  }

  private appendRevision(row: DraftRow, revision: number, source: string) {
    if (revision >= MAX_REVISIONS_PER_DRAFT) {
      throw new Error(
        `Revision limit reached (${MAX_REVISIONS_PER_DRAFT} revisions per draft).`,
      );
    }
    this.db
      .prepare(
        `INSERT INTO workflow_draft_revisions (draft_id, revision, source)
         VALUES (?, ?, ?)`,
      )
      .run(row.draft_id, revision, source);
    this.db
      .prepare("UPDATE workflow_drafts SET head_revision = ? WHERE id = ?")
      .run(revision, row.draft_id);
    return { ...row, source, revision, accepted: 0 };
  }

  review(
    owner: Owner,
    {
      draftId,
      expectedRevision,
      decision,
    }: {
      draftId: string;
      expectedRevision: number;
      decision: "accept" | "discard";
    },
  ) {
    const result = this.transaction(() => {
      const row = this.snapshot(owner, draftId);
      if (!row)
        return {
          ok: false,
          code: "NOT_FOUND",
          message: "Workflow draft not found.",
        } as const;
      if (row.revision !== expectedRevision)
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          message:
            "The draft changed during review. Refresh the diff before reviewing it again.",
        } as const;
      if (row.source === row.base)
        return {
          ok: false,
          code: "NO_CHANGES",
          message: "This revision matches its base.",
        } as const;
      if (decision === "discard") {
        if (row.accepted)
          return {
            ok: false,
            code: "REVISION_CONFLICT",
            message:
              "This draft revision was already accepted. Refresh the diff to see its current review status.",
          } as const;
        return {
          ok: true,
          row: this.appendRevision(row, row.revision + 1, row.base),
        } as const;
      }
      this.db
        .prepare(
          "INSERT OR IGNORE INTO workflow_draft_acceptances (draft_id, revision) VALUES (?, ?)",
        )
        .run(row.draft_id, row.revision);
      return { ok: true, row: { ...row, accepted: 1 } } as const;
    });
    return result.ok
      ? ({ ok: true, document: this.document(result.row) } as const)
      : result;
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

      const next = applied.changed
        ? this.appendRevision(row, applied.revision, applied.source)
        : row;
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
        row: next,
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
