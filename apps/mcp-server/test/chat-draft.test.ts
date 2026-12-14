import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BLANK_WORKFLOW, inspectWorkflow } from "@daggler/workflow";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerDraftTools, WorkflowDraftStore } from "../src/drafts/index.ts";

test("chat creation opens exact private drafts and guards edits across two same-path drafts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "daggler-chat-drafts-"));
  const path = join(directory, "drafts.sqlite");
  const store = new WorkflowDraftStore(path);
  const server = new McpServer({ name: "Daggler fixture", version: "1.0.0" });
  const client = new Client({ name: "Chat fixture", version: "1.0.0" });
  const resourceUri = "ui://daggler/workflow.html";
  registerDraftTools(server, {
    store,
    authorize: async (auth) => auth?.token,
    resourceMetadataUrl: "https://daggler.example/oauth",
    workflowResourceUri: resourceUri,
  });
  const [left, right] = InMemoryTransport.createLinkedPair();
  let token = "fixture-owner";
  let scopes = ["ci:read"];
  const send = left.send.bind(left);
  left.send = (message) =>
    send(message, { authInfo: { token, clientId: "fixture", scopes } });
  try {
    await server.connect(right);
    await client.connect(left);
    const { tools } = await client.listTools();
    const entry = tools.find(({ name }) => name === "create_workflow_draft");
    assert.deepEqual(entry?._meta?.ui, { resourceUri });
    assert.deepEqual(entry?._meta?.["openai/ui"], {
      preferredModelDisplayMode: "fullscreen",
    });
    const create = (args: Record<string, unknown>) =>
      client.callTool({ name: "create_workflow_draft", arguments: args });
    const draftPath = ".github/workflows/same.yml";
    const blankRequest = {
      template: "blank",
      path: draftPath,
      operationId: randomUUID(),
    };
    scopes = [];
    assert.equal((await create(blankRequest))._meta?.code, "UNAUTHENTICATED");
    scopes = ["ci:read"];
    assert.equal(
      (await create({ template: "blank" }))._meta?.code,
      "INVALID_INPUT",
    );
    assert.equal(
      (await create({ ...blankRequest, source: BLANK_WORKFLOW }))._meta?.code,
      "INVALID_INPUT",
    );
    const blank = await create(blankRequest);
    const draftId = blank.structuredContent?.draftId;
    assert.equal(typeof draftId, "string");
    assert.equal(blank.structuredContent?.path, draftPath);
    assert.equal(blank.structuredContent?.revision, 0);
    assert.equal(blank._meta?.source, BLANK_WORKFLOW);
    assert.equal(inspectWorkflow(BLANK_WORKFLOW).kind, "invalid");
    assert.equal(blank.structuredContent?.source, undefined);

    const template = await create({
      ...blankRequest,
      template: "node-checks",
      operationId: randomUUID(),
    });
    const templateId = template.structuredContent?.draftId;
    assert.equal(typeof templateId, "string");
    assert.notEqual(templateId, draftId);
    assert.match(String(template._meta?.source), /npm test/);
    assert.equal(template.structuredContent?.path, draftPath);
    const generated = await create({
      source: String(template._meta?.source).replace(
        "npm test",
        "echo generated fixture",
      ),
      path: draftPath,
      operationId: randomUUID(),
    });
    assert.notEqual(generated.structuredContent?.draftId, draftId);
    assert.notEqual(generated.structuredContent?.draftId, templateId);
    assert.equal(generated.structuredContent?.revision, 0);
    assert.match(String(generated._meta?.source), /echo generated fixture/);
    assert.equal(
      (await create({ ...blankRequest, path: ".github/workflows/wrong.yml" }))
        ._meta?.code,
      "OPERATION_CONFLICT",
    );
    assert.equal(
      (await create({ ...blankRequest, template: "node-checks" }))._meta?.code,
      "OPERATION_CONFLICT",
    );

    const read = (target: unknown) =>
      client.callTool({
        name: "get_workflow_draft",
        arguments: { draftId: target },
      });
    const edit = {
      name: "apply_workflow_edit",
      arguments: {
        draftId,
        expectedRevision: 0,
        operationId: randomUUID(),
        commands: [
          {
            type: "job.add",
            jobId: "test",
            runsOn: "ubuntu-latest",
            steps: [{ type: "run", run: "echo fixture" }],
          },
        ],
      },
    };
    assert.equal(
      (
        await client.callTool({
          ...edit,
          arguments: { ...edit.arguments, draftId: undefined },
        })
      ).isError,
      true,
    );
    assert.equal(
      (
        await client.callTool({
          ...edit,
          arguments: { ...edit.arguments, expectedRevision: undefined },
        })
      ).isError,
      true,
    );
    token = "another-fixture-owner";
    assert.equal((await client.callTool(edit))._meta?.code, "NOT_FOUND");
    assert.equal((await read(draftId))._meta?.code, "NOT_FOUND");
    assert.notEqual(
      (await create(blankRequest)).structuredContent?.draftId,
      draftId,
    );
    token = "fixture-owner";
    const changed = await client.callTool(edit);
    assert.equal(changed.structuredContent?.revision, 1);
    assert.equal(changed.structuredContent?.draftId, draftId);
    assert.match(String(changed._meta?.diff), /^\+.*echo fixture$/m);
    assert.equal((await read(templateId)).structuredContent?.revision, 0);
    assert.equal(
      (
        await client.callTool({
          ...edit,
          arguments: { ...edit.arguments, operationId: randomUUID() },
        })
      )._meta?.code,
      "REVISION_CONFLICT",
    );
    assert.equal(
      (await client.callTool(edit)).structuredContent?.replayed,
      true,
    );
    const replay = await create(blankRequest);
    assert.equal(replay.structuredContent?.draftId, draftId);
    assert.equal(replay.structuredContent?.revision, 1);
    assert.equal(replay.structuredContent?.replayed, true);

    const reopenedStore = new WorkflowDraftStore(path);
    try {
      const restarted = reopenedStore.createWithOperation(
        token,
        draftPath,
        BLANK_WORKFLOW,
        blankRequest.operationId,
        true,
      );
      assert.ok(restarted && "document" in restarted && restarted.replayed);
      assert.equal(restarted.document.id, draftId);
      assert.equal(restarted.document.diff, changed._meta?.diff);
    } finally {
      reopenedStore.close();
    }
  } finally {
    await client.close();
    await server.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
