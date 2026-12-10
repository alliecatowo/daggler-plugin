import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { WORKFLOW_EXAMPLE } from "@daggler/workflow";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WorkflowDraftStore } from "../src/drafts/store.ts";
import {
  registerSandboxPublishTools,
  SandboxPublisher,
} from "../src/publish/index.ts";
import { parseSandboxPublishPolicy } from "../src/publish/policy.ts";

test("publishing requires a fresh bound approval and creates only the reviewed branch", async (t) => {
  const policy = {
    owner: "Acme",
    repo: "pipeline",
    repositoryId: 77,
    baseBranch: "main",
    baseSha: "a".repeat(40),
    path: ".github/workflows/ci.yml",
  };
  assert.equal(parseSandboxPublishPolicy(undefined), undefined);
  assert.deepEqual(parseSandboxPublishPolicy(JSON.stringify(policy)), policy);
  const baseTree = "b".repeat(40);
  const nextTree = "c".repeat(40);
  const commitSha = "d".repeat(40);
  const drafts = new WorkflowDraftStore(":memory:");
  const baseSource = WORKFLOW_EXAMPLE.replace(
    "on: pull_request",
    "on:\n  push:\n    branches: [main]\n  workflow_dispatch:",
  );
  const baseBlob = "1".repeat(40);
  const otherBlob = "2".repeat(40);
  const inheritedSource = "on: push";
  const draft = drafts.create(10, policy.path, baseSource, {
    owner: policy.owner,
    repo: policy.repo,
    runId: 41,
    attempt: 1,
    headSha: policy.baseSha,
  });
  assert(draft);
  const edit = (expectedRevision: number, runsOn: string) =>
    drafts.apply(10, {
      draftId: draft.id,
      expectedRevision,
      operationId: randomUUID(),
      commands: [{ type: "job.setRunner", jobId: "build", runsOn }],
    });
  const first = edit(0, "macos-latest");
  assert(first.ok);

  const writes: string[] = [];
  let baseSha = policy.baseSha;
  let branchRef = "";
  let githubCalls = 0;
  let revokeAfterCommit = false;
  let revoked = false;
  let branchExists = false;
  let unsafeInheritedWorkflow = false;
  let draftTriggerOverride: string | undefined;
  const publisher = new SandboxPublisher(
    ":memory:",
    policy,
    {
      get(owner, id) {
        const current = drafts.get(owner, id);
        if (!current || !draftTriggerOverride) return current;
        return {
          ...current,
          source: current.source.replace(
            "on:\n  push:\n    branches: [main]\n  workflow_dispatch:",
            draftTriggerOverride,
          ),
        };
      },
    },
    async (input, options) => {
      githubCalls++;
      const pathname = decodeURIComponent(new URL(String(input)).pathname);
      assert.equal(
        new Headers(options?.headers).get("authorization"),
        "token provider-token",
      );
      const body = options?.body ? JSON.parse(String(options.body)) : undefined;
      if (options?.method === "POST") writes.push(pathname);
      const prefix = "/repos/Acme/pipeline";
      let data: unknown;
      switch (pathname) {
        case "/user/installations":
          data = {
            total_count: 1,
            installations: [
              {
                id: 8,
                account: { login: "Acme" },
                permissions: { contents: "write", workflows: "write" },
              },
            ],
          };
          break;
        case "/user/installations/8/repositories":
          data = {
            total_count: 1,
            repositories: [
              { id: 77, owner: { login: "Acme" }, name: "pipeline" },
            ],
          };
          break;
        case prefix:
          data = { id: 77, private: true, permissions: { push: true } };
          break;
        case prefix + "/branches/main":
          data = { commit: { sha: baseSha } };
          break;
        case prefix + "/git/commits/" + policy.baseSha:
          data = { sha: policy.baseSha, tree: { sha: baseTree } };
          break;
        case prefix + "/git/trees/" + baseTree:
          data = {
            truncated: false,
            sha: baseTree,
            tree: [
              {
                path: policy.path,
                type: "blob",
                mode: "100644",
                sha: baseBlob,
                size: Buffer.byteLength(baseSource),
              },
              ...(unsafeInheritedWorkflow
                ? [
                    {
                      path: ".github/workflows/extra.yml",
                      type: "blob",
                      mode: "100644",
                      sha: otherBlob,
                      size: Buffer.byteLength(inheritedSource),
                    },
                  ]
                : []),
            ],
          };
          break;
        case prefix + "/git/blobs/" + baseBlob:
        case prefix + "/git/blobs/" + otherBlob: {
          const source = pathname.endsWith(baseBlob)
            ? baseSource
            : inheritedSource;
          data = {
            sha: pathname.split("/").at(-1),
            size: Buffer.byteLength(source),
            encoding: "base64",
            content: Buffer.from(source).toString("base64"),
          };
          break;
        }
        case prefix + "/git/trees":
          assert.deepEqual(body, {
            base_tree: baseTree,
            tree: [
              {
                path: policy.path,
                type: "blob",
                mode: "100644",
                content: drafts.get(10, draft.id)?.source,
              },
            ],
          });
          data = { sha: nextTree };
          break;
        case prefix + "/git/commits":
          assert.deepEqual(body.parents, [policy.baseSha]);
          assert.equal(body.tree, nextTree);
          data = {
            sha: commitSha,
            tree: { sha: nextTree },
            parents: [{ sha: policy.baseSha }],
          };
          if (revokeAfterCommit) revoked = true;
          break;
        case prefix + "/git/refs":
          assert.match(body.ref, /^refs\/heads\/daggler\/publish\//);
          assert.deepEqual(body, { ref: branchRef, sha: commitSha });
          branchExists = true;
          throw new Error("GitHub response lost after branch creation");
        case prefix + "/git/ref/" + branchRef.slice("refs/".length):
          assert.equal(branchExists, true);
          data = { ref: branchRef, object: { type: "commit", sha: commitSha } };
          break;
        default:
          assert.fail(`Unexpected GitHub API path: ${pathname}`);
      }
      const response = Response.json(data);
      Object.defineProperty(response, "url", { value: String(input) });
      return response;
    },
  );
  const server = new McpServer({ name: "publish-test", version: "1.0.0" });
  registerSandboxPublishTools(server, {
    publisher,
    authorize: async (auth) =>
      !revoked && auth?.scopes.includes("ci:publish")
        ? {
            id: auth.token,
            identity: {
              userId: 10,
              login: "acme-user",
              accessToken: "provider-token",
            },
          }
        : undefined,
    workflowResourceUri: "ui://daggler/workflow.html",
    resourceMetadataUrl:
      "https://daggler.example/.well-known/oauth-protected-resource/mcp",
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  let authInfo: AuthInfo = {
    token: "first-grant",
    clientId: "test-client",
    scopes: ["ci:run"],
  };
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) =>
    send(message, { ...options, authInfo });
  const client = new Client({ name: "publish-test-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    publisher.close();
    drafts.close();
  });
  const prepare = (expectedRevision: number) =>
    client.callTool({
      name: "prepare_workflow_publish",
      arguments: { draftId: draft.id, expectedRevision },
    });
  const confirm = (approvalToken: unknown) =>
    client.callTool({
      name: "confirm_workflow_publish",
      arguments: { approvalToken },
    });
  assert.equal((await prepare(1)).isError, true);
  assert.equal(githubCalls, 0);
  authInfo = { ...authInfo, scopes: ["ci:publish"] };
  for (const triggers of [
    "on: push",
    'on: {push: {branches: ["daggler/publish/**"]}}',
    `on: {push: {branches: [daggler/publish/${draft.id}-1]}}`,
    "on: workflow_dispatch",
  ]) {
    draftTriggerOverride = triggers;
    const refused = await prepare(1);
    assert.equal(refused.isError, true);
    assert.equal(refused._meta?.approvalToken, undefined);
    assert.deepEqual(writes, []);
  }
  draftTriggerOverride = undefined;

  const inherited = await prepare(1);
  unsafeInheritedWorkflow = true;
  const refused = await confirm(inherited._meta?.approvalToken);
  assert.equal(refused.isError, true);
  assert.match(JSON.stringify(refused.content), /pinned sandbox tree/);
  assert.deepEqual(writes, []);
  unsafeInheritedWorkflow = false;

  const stale = await prepare(1);
  assert.equal(stale.isError, undefined, JSON.stringify(stale.content));
  assert.match(String(stale._meta?.diff), /macos-latest/);
  assert.equal(stale.structuredContent?.approvalToken, undefined);
  assert.equal(stale.structuredContent?.diff, undefined);
  assert.deepEqual(writes, []);
  assert(edit(1, "windows-latest").ok);
  assert.equal((await confirm(stale._meta?.approvalToken)).isError, true);
  assert.deepEqual(writes, []);

  const moved = await prepare(2);
  baseSha = "e".repeat(40);
  assert.equal((await confirm(moved._meta?.approvalToken)).isError, true);
  assert.deepEqual(writes, []);
  baseSha = policy.baseSha;

  const disconnecting = await prepare(2);
  revokeAfterCommit = true;
  const disconnected = await confirm(disconnecting._meta?.approvalToken);
  assert.equal(disconnected.isError, true);
  assert.match(
    JSON.stringify(disconnected.content),
    /publish connection changed/,
  );
  assert.deepEqual(writes.splice(0), [
    "/repos/Acme/pipeline/git/trees",
    "/repos/Acme/pipeline/git/commits",
  ]);
  revoked = false;
  revokeAfterCommit = false;

  const review = await prepare(2);
  branchRef = `refs/heads/daggler/publish/${draft.id}-2`;
  authInfo.token = "other-grant";
  assert.equal((await confirm(review._meta?.approvalToken)).isError, true);
  assert.deepEqual(writes, []);
  authInfo.token = "first-grant";
  const [one, two] = await Promise.all([
    confirm(review._meta?.approvalToken),
    confirm(review._meta?.approvalToken),
  ]);
  const outcomes = [one, two];
  assert.equal(outcomes.filter((result) => result.isError).length, 1);
  const result = outcomes.find((result) => !result.isError);
  assert.equal(result?.structuredContent?.status, "published");
  assert.equal(result?.structuredContent?.commitSha, commitSha);
  assert.deepEqual(writes, [
    "/repos/Acme/pipeline/git/trees",
    "/repos/Acme/pipeline/git/commits",
    "/repos/Acme/pipeline/git/refs",
  ]);
});
