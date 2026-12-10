import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerLocalCatalog } from "../src/local/catalog.ts";

const path = ".github/workflows/ci.yml";
const original = "name: Fixture\r\non: workflow_dispatch\r\n";
const external = original + "# changed outside Daggler\r\n";
const authored = original + "# reviewed Daggler change\r\n";

test("paired MCP files round-trip exact text and preserve a newer disk version", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "daggler-file-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-b", "main");
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  const file = join(root, path);
  await writeFile(file, original);
  git("add", path);
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "original",
  );
  const server = new McpServer({ name: "local-test", version: "1" });
  registerLocalCatalog(server, root);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "local-test-client", version: "1" });
  await client.connect(clientTransport);
  t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });
  const version = (result: Awaited<ReturnType<typeof call>>) => {
    const etag = (result._meta?.fileVersion as { etag?: string } | undefined)
      ?.etag;
    assert.ok(etag);
    return etag;
  };
  const { tools } = await client.listTools();
  const open = tools.find((tool) => tool.name === "open_local_workflow");
  assert.deepEqual((open?._meta?.ui as { visibility: string[] }).visibility, [
    "app",
    "model",
  ]);
  for (const name of [
    "get_open_workflow_path",
    "read_local_workflow",
    "save_local_workflow",
  ]) {
    const tool = tools.find((tool) => tool.name === name);
    assert.deepEqual((tool?._meta?.ui as { visibility: string[] }).visibility, [
      "app",
    ]);
  }

  const locate = (filePath?: string) =>
    client.callTool({
      name: "get_open_workflow_path",
      arguments: {},
      ...(filePath && { _meta: { "openai/resource": { path: filePath } } }),
    });
  const located = await locate(file);
  assert.deepEqual(located, { content: [], structuredContent: { path } });
  assert.deepEqual((await locate()).structuredContent, {});
  assert.deepEqual(
    (await locate(join(root, "other", path))).structuredContent,
    {},
  );
  assert.deepEqual(
    (await locate(join(root, ".github/workflows/nope.yml"))).structuredContent,
    {},
  );
  const alias = join(root, ".github/workflows/alias.yml");
  await symlink(file, alias);
  assert.deepEqual((await locate(alias)).structuredContent, {});
  await rm(alias);
  const saveTool = tools.find((tool) => tool.name === "save_local_workflow");
  assert.equal(saveTool?.annotations?.destructiveHint, true);

  const opened = await call("open_local_workflow", { path });
  assert.equal(opened._meta?.source, original);
  const before = version(opened);
  const historical = await call("open_local_workflow", {
    path,
    ref: "refs/heads/main",
  });
  assert.equal(historical._meta?.source, original);
  assert.equal(historical._meta?.fileVersion, undefined);
  assert.equal(
    (
      await call("save_local_workflow", {
        path,
        ref: "refs/heads/main",
        ifMatch: before,
        source: authored,
      })
    ).isError,
    true,
  );

  await writeFile(file, external);
  const conflict = await call("save_local_workflow", {
    path,
    ifMatch: before,
    source: authored,
  });
  assert.equal(conflict.structuredContent?.outcome, "conflict");
  assert.equal(conflict._meta?.source, external);
  assert.equal(await readFile(file, "utf8"), external);
  const reloaded = await call("read_local_workflow", { path });
  assert.equal(version(reloaded), version(conflict));
  assert.equal(reloaded._meta?.source, external);

  const both = await Promise.all([
    call("save_local_workflow", {
      path,
      ifMatch: version(reloaded),
      source: authored,
    }),
    call("save_local_workflow", {
      path,
      ifMatch: version(reloaded),
      source: original,
    }),
  ]);
  assert.deepEqual(
    both.map((result) => result.structuredContent?.outcome).sort(),
    ["conflict", "saved"],
  );
  const saved = both.find(
    (result) => result.structuredContent?.outcome === "saved",
  )!;
  assert.equal(await readFile(file, "utf8"), saved._meta?.source);
  assert.notEqual(version(saved), before);
  assert.deepEqual(await readdir(join(root, ".github/workflows")), ["ci.yml"]);

  const other = ".github/workflows/other.yml";
  await writeFile(join(root, other), String(saved._meta?.source));
  const wrongFile = await call("save_local_workflow", {
    path: other,
    ifMatch: version(saved),
    source: external,
  });
  assert.equal(wrongFile.structuredContent?.outcome, "conflict");
  assert.equal(await readFile(join(root, other), "utf8"), saved._meta?.source);

  assert.equal(
    (await call("read_local_workflow", { path: "../ci.yml" })).isError,
    true,
  );
  await rm(join(root, other));
  await symlink(file, join(root, other));
  assert.equal(
    (await call("read_local_workflow", { path: other })).isError,
    true,
  );
  assert.equal(
    (
      await call("save_local_workflow", {
        path: other,
        ifMatch: version(saved),
        source: external,
      })
    ).isError,
    true,
  );
  await rm(join(root, other));
  await writeFile(join(root, other), "é".repeat(140_000));
  assert.equal(
    (await call("read_local_workflow", { path: other })).isError,
    true,
  );

  const workflows = join(root, ".github/workflows");
  await rm(workflows, { recursive: true });
  await mkdir(join(root, "outside"));
  await writeFile(join(root, "outside/ci.yml"), external);
  await symlink(join(root, "outside"), workflows);
  assert.equal((await call("read_local_workflow", { path })).isError, true);
  assert.equal(
    (
      await call("save_local_workflow", {
        path,
        ifMatch: version(saved),
        source: authored,
      })
    ).isError,
    true,
  );
  assert.equal(await readFile(join(root, "outside/ci.yml"), "utf8"), external);
});

test("paired tools reject a replaced checkout root until it is paired again", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "daggler-paired-root-test-"));
  t.after(() => rm(parent, { force: true, recursive: true }));
  const root = join(parent, "paired");
  const moved = join(parent, "original");
  async function createCheckout(folder: string, source: string) {
    await mkdir(join(folder, ".github/workflows"), { recursive: true });
    execFileSync("git", ["init", "-b", "main"], {
      cwd: folder,
      stdio: "ignore",
    });
    await writeFile(join(folder, path), source);
  }

  await createCheckout(root, original);
  const server = new McpServer({ name: "paired-root-test", version: "1" });
  registerLocalCatalog(server, root);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "paired-root-test-client", version: "1" });
  await client.connect(clientTransport);
  t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });
  const reviewed = await call("read_local_workflow", { path });
  const etag = (reviewed._meta?.fileVersion as { etag?: string })?.etag;
  assert.ok(etag);

  async function assertUnpaired() {
    const calls = await Promise.all([
      call("list_local_workflows", {}),
      call("open_local_workflow", { path }),
      call("read_local_workflow", { path }),
      call("save_local_workflow", { path, ifMatch: etag, source: authored }),
    ]);
    for (const result of calls) {
      assert.equal(result.isError, true);
      assert.equal(result._meta?.source, undefined);
    }
    assert.equal(await readFile(join(root, path), "utf8"), external);
  }

  await rename(root, moved);
  await createCheckout(root, external);
  await assertUnpaired();
  const replacement = join(parent, "replacement");
  await rename(root, replacement);
  await symlink(replacement, root);
  await assertUnpaired();
  assert.equal(await readFile(join(moved, path), "utf8"), original);
});
