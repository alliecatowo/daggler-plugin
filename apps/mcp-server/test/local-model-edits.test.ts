import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.ts";

const path = ".github/workflows/checks.yml";
const original = [
  "name: Checks",
  "# local-only-comment",
  "on: workflow_dispatch",
  "jobs:",
  "  build:",
  "    runs-on: ubuntu-latest",
  "    steps: [{run: echo local-only-command}]",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps: [{run: echo tests}]",
  "",
].join("\n");

test("model edits use the paired snapshot and never overwrite a newer working file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "daggler-model-edits-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const previous = process.env.DAGGLER_LOCAL_WORKSPACE;
  process.env.DAGGLER_LOCAL_WORKSPACE = root;
  t.after(() => {
    if (previous === undefined) delete process.env.DAGGLER_LOCAL_WORKSPACE;
    else process.env.DAGGLER_LOCAL_WORKSPACE = previous;
  });
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  const file = join(root, path);
  await writeFile(file, original);

  const connect = async (local: boolean) => {
    const server = createMcpServer({ local });
    const client = new Client({ name: "test", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    t.after(() => client.close());
    return client;
  };
  const local = await connect(true);
  const remote = await connect(false);
  const remoteTools = (await remote.listTools()).tools;
  assert.ok(!remoteTools.some(({ name }) => name === "edit_local_workflow"));
  assert.ok(!remoteTools.some(({ name }) => name === "inspect_local_workflow"));
  const localTools = (await local.listTools()).tools;
  const editTool = localTools.find(
    ({ name }) => name === "edit_local_workflow",
  );
  assert.equal(editTool?.annotations?.destructiveHint, true);

  const call = (name: string, args: Record<string, unknown> = { path }) =>
    local.callTool({ name, arguments: args });
  const inspection = await call("inspect_local_workflow");
  assert.equal(inspection.isError, undefined);
  const version = inspection.structuredContent?.version;
  assert.equal(typeof version, "string");
  assert.deepEqual(inspection.content, [
    {
      type: "text",
      text: `Saved workflow YAML for ${path}\nSave version ${version}\n\n${original}`,
    },
  ]);
  assert.deepEqual(inspection.structuredContent?.graph, {
    kind: "workflow",
    jobs: [
      { id: "build", steps: ["run"] },
      { id: "test", steps: ["run"] },
    ],
    edges: [],
  });

  const fromEditor = await call("read_local_workflow");
  assert.deepEqual(fromEditor._meta?.fileVersion, { etag: version });
  const outside = await call("inspect_local_workflow", { path: file });
  assert.equal(outside.isError, true);
  const edit = await call("edit_local_workflow", {
    path,
    expectedVersion: version,
    commands: [{ type: "job.addNeed", jobId: "test", need: "build" }],
  });
  assert.equal(edit.isError, undefined);
  assert.deepEqual(
    (edit.structuredContent?.graph as { edges?: unknown })?.edges,
    [{ source: "build", target: "test" }],
  );
  assert.notEqual(edit.structuredContent?.version, version);
  assert.doesNotMatch(JSON.stringify(edit), /local-only|runs-on/);
  const saved = await readFile(file, "utf8");
  assert.match(saved, /needs:\n\s+- build/);
  assert.match(saved, /# local-only-comment/);

  const external = saved + "# direct editor change\n";
  await writeFile(file, external);
  const stale = await call("edit_local_workflow", {
    path,
    expectedVersion: edit.structuredContent?.version,
    commands: [{ type: "job.removeNeed", jobId: "test", need: "build" }],
  });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /changed on disk/);
  assert.equal(await readFile(file, "utf8"), external);

  const invalid = external.replace(
    "on: workflow_dispatch",
    "on: [workflow_dispatch",
  );
  await writeFile(file, invalid);
  const invalidSnapshot = await call("inspect_local_workflow");
  const invalidVersion = invalidSnapshot.structuredContent?.version;
  assert.equal(invalidSnapshot.isError, undefined);
  assert.match(
    JSON.stringify(invalidSnapshot.structuredContent?.diagnostics),
    /error/,
  );
  const ambiguous = await call("edit_local_workflow", {
    path,
    expectedVersion: invalidVersion,
    replacement: { oldText: "runs-on", newText: "name" },
  });
  assert.equal(ambiguous.isError, true);
  assert.equal(await readFile(file, "utf8"), invalid);

  const repaired = await call("edit_local_workflow", {
    path,
    expectedVersion: invalidVersion,
    replacement: {
      oldText: "on: [workflow_dispatch",
      newText: "on: workflow_dispatch",
    },
  });
  assert.equal(repaired.isError, undefined);
  assert.equal(repaired.structuredContent?.changed, true);
  assert.equal(await readFile(file, "utf8"), external);
});
