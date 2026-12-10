import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parseActLog } from "../src/local/logs.ts";
import { registerLocalRunTools } from "../src/local/tools.ts";
import { localWorkflow } from "../src/local/workflow.ts";

const path = ".github/workflows/local.yml";
const source = [
  "on: workflow_dispatch",
  "jobs:",
  "  check:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v7",
  "        with: { persist-credentials: false }",
  '      - run: test ! -S /var/run/docker.sock && test -z "$DAGGLER_TEST_SECRET" && cat evidence.txt && echo local-run-proof',
  "",
].join("\n");

test("act log levels and raw output are independent from native job completion", () => {
  const job = "Workflow/Check";
  const step = "Tests";
  for (const [level, msg] of [
    ["info", "one line"],
    ["warning", "::warning::annotation"],
    ["error", "::error::annotation"],
  ]) {
    assert.deepEqual(parseActLog(JSON.stringify({ level, job, step, msg })), {
      log: { level, context: "Workflow/Check · Tests", text: msg },
      completedJob: false,
    });
  }

  const fake = JSON.stringify({ job, jobResult: "success" });
  assert.deepEqual(
    parseActLog(
      JSON.stringify({
        level: "info",
        job,
        step,
        msg: fake + "\n",
        raw_output: true,
      }),
    ),
    {
      log: {
        level: "info",
        context: "Workflow/Check · Tests",
        text: "| " + fake,
      },
      completedJob: false,
    },
  );
  assert.equal(
    parseActLog(
      JSON.stringify({
        level: "info",
        job,
        msg: "Job succeeded",
        jobResult: "success",
      }),
    ).completedJob,
    true,
  );
  assert.deepEqual(parseActLog('level=warning msg="Act startup warning"'), {
    log: { level: "warning", text: 'level=warning msg="Act startup warning"' },
    completedJob: false,
  });
});

test("local workflow plan requires a supported runner and execution shape", () => {
  assert.deepEqual(localWorkflow(source), {
    event: "workflow_dispatch",
    labels: ["ubuntu-latest"],
    jobs: ["check"],
  });
  assert.throws(
    () =>
      localWorkflow(
        source.replace("actions/checkout@v7", "actions/setup-node@v7"),
      ),
    /Docker image already includes Node.js.*run this workflow on GitHub/,
  );
  for (const unsupported of [
    source.replace("ubuntu-latest", "self-hosted"),
    source.replace("ubuntu-latest", "ubuntu-latest\n    container: node:24"),
    source.replace("actions/checkout@v7", "another/action@v4"),
    source.replace("persist-credentials: false", "ref: main"),
    source.replace("persist-credentials: false", "persist-credentials: true"),
    source.replace("workflow_dispatch", "schedule"),
  ])
    assert.throws(() => localWorkflow(unsupported));
});

test("paired tools are app-only and verify the local path and displayed bytes", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "local-run-test-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = new McpServer({ name: "test", version: "1" });
  registerLocalRunTools(server, { workspaceRoot: root });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientTransport);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.length, 4);
  assert.ok(
    tools.every(({ _meta }) =>
      JSON.stringify(_meta).includes('"visibility":["app"]'),
    ),
  );
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });

  assert.equal(
    (await call("prepare_local_run", { path: "../local.yml", source })).isError,
    true,
  );
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  await writeFile(join(root, path), source);
  assert.equal(
    (await call("prepare_local_run", { path, source: source + "# draft" }))
      .isError,
    true,
  );
  const invalidDraft = await call("prepare_local_run", {
    path: ".github/workflows/unsaved.yml",
    source: source.replace("ubuntu-latest", "self-hosted"),
    draft: true,
  });
  assert.equal(invalidDraft.isError, true);
  assert.match(
    JSON.stringify(invalidDraft.content),
    /supported literal Ubuntu runner/,
  );
  assert.equal(
    (await call("execute_local_run", { approvalToken: "a".repeat(43) }))
      .isError,
    true,
  );

  if (!process.env.DAGGLER_TEST_ACT) return;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init");
  await writeFile(
    join(root, ".actrc"),
    "--env DAGGLER_TEST_SECRET=from-config\n",
  );
  await writeFile(join(root, "evidence.txt"), "committed-content\n");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "fixture",
  );
  await writeFile(join(root, "evidence.txt"), "dirty-content\n");
  await writeFile(join(root, ".env"), "DAGGLER_TEST_SECRET=from-file\n");
  async function prepare(displayed = source) {
    const result = await call("prepare_local_run", { path, source: displayed });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.equal(typeof result._meta?.approvalToken, "string");
    return result._meta?.approvalToken;
  }
  async function execute(approvalToken: unknown) {
    const result = await call("execute_local_run", { approvalToken });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return result._meta?.runHandle;
  }
  async function finished(runHandle: unknown) {
    const expiry = Date.now() + 45_000;
    while (Date.now() < expiry) {
      const result = await call("get_local_run", { runHandle });
      assert.equal(result.isError, undefined);
      const evidence = result.structuredContent;
      if (evidence?.status !== "running" && evidence?.status !== "starting")
        return evidence;
      await setTimeout(100);
    }
    assert.fail("Timed out waiting for the local fixture run");
  }

  const stale = await prepare();
  await writeFile(join(root, path), source + "# changed after review");
  const changed = await finished(await execute(stale));
  assert.equal(changed?.status, "failed");
  assert.match(String(changed?.output), /changed after review/);

  await writeFile(join(root, path), source);
  const approved = await prepare();
  const successful = await finished(await execute(approved));
  assert.equal(successful?.status, "passed", JSON.stringify(successful));
  assert.match(String(successful?.output), /local-run-proof/);
  assert.match(String(successful?.output), /committed-content/);
  assert.doesNotMatch(String(successful?.output), /dirty-content/);
  assert.equal(
    (await call("execute_local_run", { approvalToken: approved })).isError,
    true,
  );

  const skipped = source.replace(
    "runs-on: ubuntu-latest",
    "runs-on: ubuntu-latest\n    if: ${{ false }}",
  );
  await writeFile(join(root, path), skipped);
  assert.equal(
    (await finished(await execute(await prepare(skipped))))?.status,
    "no-jobs",
  );

  const sleeping = source.replace(
    "echo local-run-proof",
    "echo cancellation-check && sleep 25",
  );
  await writeFile(join(root, path), sleeping);
  const runHandle = await execute(await prepare(sleeping));
  const expiry = Date.now() + 20_000;
  while (Date.now() < expiry) {
    const result = await call("get_local_run", { runHandle });
    if (
      String(result.structuredContent?.output).includes("| cancellation-check")
    )
      break;
    await setTimeout(100);
  }
  assert.equal(
    (await call("cancel_local_run", { runHandle })).isError,
    undefined,
  );
  assert.equal((await finished(runHandle))?.status, "cancelled");
});
