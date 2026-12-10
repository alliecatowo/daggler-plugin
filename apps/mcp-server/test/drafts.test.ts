import assert from "node:assert/strict";
import { draftReviewTraceKey } from "@daggler/ci-contracts";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WORKFLOW_EXAMPLE } from "@daggler/workflow";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerDraftTools, WorkflowDraftStore } from "../src/drafts/index.ts";
import type { DraftEdit } from "../src/drafts/store.ts";

const runOrigin = {
  owner: "Acme",
  repo: "pipeline",
  runId: 147,
  attempt: 2,
  headSha: "f".repeat(40),
};
const runPath = ".github/workflows/ci.yml";

test("persists private revisions and cumulative diff across connections", () => {
  const directory = mkdtempSync(join(tmpdir(), "daggler-draft-"));
  const file = join(directory, "daggler.sqlite");
  try {
    const first = new WorkflowDraftStore(file);
    const second = new WorkflowDraftStore(file);
    let draftId: string;
    const request = {
      operationId: randomUUID(),
      expectedRevision: 0,
      commands: [
        { type: "job.setRunner", jobId: "build", runsOn: "macos-latest" },
      ],
    } as Omit<DraftEdit, "draftId">;
    try {
      assert.equal(
        first.create(11, "manifest.yml", "apiVersion: v1"),
        undefined,
      );
      const draft = first.create(11, runPath, WORKFLOW_EXAMPLE, runOrigin);
      assert.ok(draft);
      draftId = draft.id;
      assert.equal(second.get(22, draftId), undefined);
      const forbidden = second.apply(22, { ...request, draftId });
      assert.ok(!forbidden.ok && forbidden.code === "NOT_FOUND");

      const committed = second.apply(11, { ...request, draftId });
      assert.ok(committed.ok);
      assert.equal(committed.document.revision, 1);
      assert.equal(committed.resultingRevision, 1);
      assert.equal(committed.replayed, false);
      assert.match(committed.document.diff, /^\+.*runs-on: macos-latest$/m);

      const rejected = first.apply(11, {
        ...request,
        draftId,
        operationId: randomUUID(),
      });
      assert.ok(!rejected.ok && rejected.code === "REVISION_CONFLICT");
      const wrongBody = first.apply(11, {
        ...request,
        draftId,
        expectedRevision: 1,
      });
      assert.ok(!wrongBody.ok && wrongBody.code === "OPERATION_CONFLICT");

      const next = first.apply(11, {
        draftId,
        expectedRevision: 1,
        operationId: randomUUID(),
        commands: [
          {
            type: "step.add",
            jobId: "build",
            step: { type: "run", run: "echo hello" },
          },
        ],
      });
      assert.ok(next.ok);
      assert.equal(next.document.revision, 2);
      assert.match(next.document.diff, /^\+.*runs-on: macos-latest$/m);
      assert.match(next.document.diff, /^\+.*run: echo hello$/m);

      const replay = second.apply(11, { ...request, draftId });
      assert.ok(replay.ok);
      assert.equal(replay.replayed, true);
      assert.equal(replay.document.revision, 2);
      assert.equal(replay.resultingRevision, 1);
      assert.equal(replay.document.source, next.document.source);
    } finally {
      first.close();
      second.close();
    }
    const reopened = new WorkflowDraftStore(file);
    try {
      assert.equal(reopened.get(11, draftId)?.revision, 2);
      assert.deepEqual(reopened.get(11, draftId)?.origin, runOrigin);
      assert.equal(reopened.get(22, draftId), undefined);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("reviews one private draft revision and discards by restoring the exact base", () => {
  const store = new WorkflowDraftStore(":memory:");
  try {
    const base = WORKFLOW_EXAMPLE.replaceAll("\n", "\r\n");
    const draft = store.create(11, runPath, base, runOrigin);
    assert.ok(draft);
    const draftId = draft.id;
    const edit = (expectedRevision: number, runsOn: string) =>
      store.apply(11, {
        draftId,
        expectedRevision,
        operationId: randomUUID(),
        commands: [{ type: "job.setRunner", jobId: "build", runsOn }],
      });
    const review = (
      expectedRevision: number,
      decision: "accept" | "discard",
      owner = 11,
    ) => store.review(owner, { draftId, expectedRevision, decision });

    const noChanges = review(0, "accept");
    assert.ok(!noChanges.ok && noChanges.code === "NO_CHANGES");
    const changed = edit(0, "macos-latest");
    assert.ok(changed.ok);
    const forbidden = review(1, "discard", 22);
    assert.ok(!forbidden.ok && forbidden.code === "NOT_FOUND");
    const accepted = review(1, "accept");
    assert.ok(accepted.ok && accepted.document.accepted);
    assert.equal(accepted.document.revision, 1);
    assert.equal(accepted.document.diff, changed.document.diff);
    assert.equal(store.get(11, draftId)?.accepted, true);
    assert.deepEqual(review(1, "accept"), accepted);
    const discardAfterAcceptance = review(1, "discard");
    assert.ok(
      !discardAfterAcceptance.ok &&
        discardAfterAcceptance.code === "REVISION_CONFLICT",
    );
    assert.deepEqual(store.get(11, draftId), accepted.document);

    const updated = edit(1, "windows-latest");
    assert.ok(updated.ok && !updated.document.accepted);
    for (const decision of ["accept", "discard"] as const) {
      const stale = review(1, decision);
      assert.ok(!stale.ok && stale.code === "REVISION_CONFLICT");
    }
    const discarded = review(2, "discard");
    assert.ok(discarded.ok);
    assert.equal(discarded.document.revision, 3);
    assert.equal(discarded.document.source, base);
    assert.equal(discarded.document.diff, "");
    assert.deepEqual(discarded.document.origin, runOrigin);
    const duplicate = review(2, "discard");
    assert.ok(!duplicate.ok && duplicate.code === "REVISION_CONFLICT");
    assert.equal(store.get(11, draftId)?.revision, 3);
  } finally {
    store.close();
  }
});

test("requires linked identity and exposes private YAML and diff only to the widget", async (t) => {
  const reviewLog = t.mock.method(console, "info", () => {});
  const store = new WorkflowDraftStore(":memory:");
  const server = new McpServer({
    name: "Daggler draft test",
    version: "0.1.0",
  });
  const workflowResourceUri = "ui://daggler/workflow.html";
  const fileOrigin = {
    owner: "Acme",
    repo: "pipeline",
    expectedRepositoryId: 7,
    workflowId: 9,
    ref: "refs/heads/main",
    headSha: "c".repeat(40),
    path: ".github/workflows/nightly.yml",
  };
  let repositoryReads = 0;
  let githubReads = 0;
  registerDraftTools(server, {
    authorize: async (auth) =>
      auth?.token === "owner" ? 11 : auth?.token === "other" ? 22 : undefined,
    resourceMetadataUrl:
      "https://daggler.example/.well-known/oauth-protected-resource/mcp",
    workflowResourceUri,
    store,
    githubRepositorySource: async (auth) => {
      repositoryReads++;
      assert.equal(auth?.token, "owner");
      return { fileOrigin, source: WORKFLOW_EXAMPLE };
    },
    githubRunSource: async (auth, origin) => {
      githubReads++;
      assert.equal(auth?.token, "owner");
      assert.equal(origin.runId, runOrigin.runId);
      assert.equal(origin.attempt, runOrigin.attempt);
      return {
        path: runPath,
        source: WORKFLOW_EXAMPLE,
        headSha: runOrigin.headSha,
      };
    },
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  let authInfo: AuthInfo | undefined;
  const transportSend = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message) => transportSend(message, { authInfo });
  const client = new Client({ name: "Daggler draft test", version: "0.1.0" });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const editTool = tools.find(({ name }) => name === "apply_workflow_edit");
    assert.deepEqual(
      tools.find(({ name }) => name === "review_workflow_draft")?._meta?.ui,
      { resourceUri: workflowResourceUri, visibility: ["app"] },
    );
    assert.ok(editTool);
    assert.equal(editTool.annotations?.idempotentHint, true);
    assert.deepEqual(editTool._meta?.securitySchemes, [
      { type: "oauth2", scopes: ["ci:read"] },
    ]);
    assert.deepEqual(editTool._meta?.ui, { resourceUri: workflowResourceUri });
    const unauthorized = await client.callTool({
      name: "create_workflow_draft",
      arguments: { source: WORKFLOW_EXAMPLE },
    });
    assert.equal(unauthorized.isError, true);
    assert.match(
      String(unauthorized._meta?.["mcp/www_authenticate"]),
      /resource_metadata=.*\.well-known/,
    );

    const fromFile = {
      name: "create_repository_workflow_draft",
      arguments: fileOrigin,
    };
    assert.equal((await client.callTool(fromFile)).isError, true);
    assert.equal(repositoryReads, 0);
    const fromRun = { name: "create_run_workflow_draft", arguments: runOrigin };
    assert.equal((await client.callTool(fromRun)).isError, true);
    assert.equal(githubReads, 0);
    authInfo = { clientId: "client", token: "owner", scopes: ["ci:read"] };
    for (const change of [
      { path: ".github/workflows/moved.yml" },
      { headSha: "d".repeat(40) },
    ]) {
      const staleFile = await client.callTool({
        ...fromFile,
        arguments: { ...fileOrigin, ...change },
      });
      assert.equal(staleFile._meta?.code, "SOURCE_CHANGED");
    }
    const fileDraft = await client.callTool(fromFile);
    assert.deepEqual(fileDraft.structuredContent?.fileOrigin, fileOrigin);
    assert.equal(fileDraft.structuredContent?.origin, undefined);
    const reopenedFile = await client.callTool({
      name: "get_workflow_draft",
      arguments: { draftId: fileDraft.structuredContent?.draftId },
    });
    assert.deepEqual(reopenedFile.structuredContent?.fileOrigin, fileOrigin);
    assert.equal(reopenedFile._meta?.source, WORKFLOW_EXAMPLE);
    const stale = await client.callTool({
      ...fromRun,
      arguments: { ...runOrigin, headSha: "a".repeat(40) },
    });
    assert.equal(stale._meta?.code, "SOURCE_CHANGED");
    const created = await client.callTool(fromRun);
    assert.equal(created.isError, undefined);
    const draft = created.structuredContent as Record<string, unknown>;
    assert.equal(draft.sourceKind, "draft");
    assert.ok(typeof draft.draftId === "string");
    assert.equal(draft.source, undefined);
    assert.deepEqual(draft.origin, runOrigin);
    assert.equal(created._meta?.source, WORKFLOW_EXAMPLE);
    const draftId = draft.draftId;
    const modified = await client.callTool({
      name: "apply_workflow_edit",
      arguments: {
        draftId,
        operationId: randomUUID(),
        expectedRevision: 0,
        commands: [
          { type: "job.setRunner", jobId: "build", runsOn: "macos-latest" },
        ],
      },
    });
    assert.equal(modified.isError, undefined);
    assert.equal(
      (modified.structuredContent as Record<string, unknown>).revision,
      1,
    );
    assert.deepEqual(modified.structuredContent?.origin, runOrigin);
    assert.match(String(modified._meta?.diff), /^\+.*runs-on: macos-latest$/m);
    const preview = await client.callTool({
      name: "preview_workflow_diff",
      arguments: { draftId },
    });
    assert.equal(
      (preview.structuredContent as Record<string, unknown>).view,
      "diff",
    );
    assert.equal(preview._meta?.diff, modified._meta?.diff);
    const traceId = randomUUID();
    const decide = {
      _meta: { [draftReviewTraceKey]: traceId },
      name: "review_workflow_draft",
      arguments: { draftId, expectedRevision: 1, decision: "accept" },
    };
    const accepted = await client.callTool(decide);
    assert.equal(accepted.structuredContent?.accepted, true);
    assert.equal(accepted._meta?.diff, preview._meta?.diff);

    authInfo = { clientId: "client", token: "other", scopes: ["ci:read"] };
    assert.equal((await client.callTool(decide))._meta?.code, "NOT_FOUND");
    const privateDraft = await client.callTool({
      name: "get_workflow_draft",
      arguments: { draftId },
    });
    assert.equal(privateDraft.isError, true);
    assert.equal(privateDraft._meta?.code, "NOT_FOUND");
    assert.equal(privateDraft._meta?.source, undefined);
    assert.deepEqual(
      reviewLog.mock.calls.map((call) => call.arguments),
      [
        [
          "Daggler draft review handled",
          { traceId, decision: "accept", outcome: "ok" },
        ],
        [
          "Daggler draft review handled",
          { traceId, decision: "accept", outcome: "NOT_FOUND" },
        ],
      ],
    );
  } finally {
    await client.close();
    await server.close();
    store.close();
  }
});
