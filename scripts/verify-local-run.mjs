import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chromium } from "playwright-core";
import { workflowYaml } from "../packages/workflow/dist/index.js";

const fixture = await realpath(
  await mkdtemp(join(tmpdir(), "daggler-packaged-local-")),
);
const plugin = fileURLToPath(new URL("../dist/daggler/", import.meta.url));
const path = ".github/workflows/project-checks.yml";
const uri = "host-resource://project-checks";
const source = workflowYaml("Project checks", "workflow_dispatch", [
  {
    type: "job.add",
    jobId: "check",
    name: "Check",
    runsOn: "ubuntu-latest",
    needs: [],
    steps: [
      {
        type: "run",
        name: "Run check",
        run: [
          'echo "Workflow ready"',
          'echo "::warning::Local warning proof"',
          'echo "::error::Local error annotation proof"',
          'echo "Local stderr proof" >&2',
          "sleep 3",
        ].join("\n"),
      },
    ],
  },
]);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["apps/mcp-server/dist/stdio.mjs"],
  cwd: plugin,
  stderr: "inherit",
  env: {
    PATH: process.env.PATH,
    DAGGLER_LOCAL_WORKSPACE: fixture,
    ...(process.env.DAGGLER_ACT_IMAGE && {
      DAGGLER_ACT_IMAGE: process.env.DAGGLER_ACT_IMAGE,
    }),
  },
});
const client = new Client({
  name: "daggler-local-browser-smoke",
  version: "1.0.0",
});

let hostServer;
let browser;
try {
  await mkdir(join(fixture, ".github", "workflows"), { recursive: true });
  await writeFile(join(fixture, path), source);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: fixture,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  git("init");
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
    "Starter workflow",
  );
  const revision = git("rev-parse", "HEAD").trim();
  await client.connect(transport);
  const { tools } = await client.listTools();
  const branch = git("symbolic-ref", "--short", "HEAD").trim();
  git(
    "remote",
    "add",
    "origin",
    "https://sample@github.com/acme/workflow-checks.git",
  );
  git("update-ref", "refs/remotes/origin/qa", revision);
  const catalog = await client.callTool({
    name: "list_local_workflows",
    arguments: {},
  });
  assert.equal(catalog.structuredContent.repository, "acme/workflow-checks");
  assert.equal(catalog.structuredContent.branch, branch);
  assert.ok(
    catalog.structuredContent.branches.includes("refs/remotes/origin/qa"),
  );
  assert.ok(catalog.structuredContent.paths.includes(path));
  const originFile = await client.callTool({
    name: "open_local_workflow",
    arguments: { ref: "refs/remotes/origin/qa", path },
  });
  assert.equal(originFile._meta.source, source);
  assert.equal(originFile.structuredContent.localOrigin.revision, revision);
  const prepare = tools.find(({ name }) => name === "prepare_local_run");
  assert.deepEqual(prepare?._meta?.ui?.visibility, ["app"]);
  const { contents } = await client.readResource({
    uri: prepare._meta.ui.resourceUri,
  });
  const widget = contents[0].text;
  const envMeta = widget.match(
    /<meta name="daggler-environment" content="([^"]+)">/,
  );
  assert.ok(envMeta, "Expected daggler-environment meta tag");
  assert.equal(
    JSON.parse(envMeta[1].replaceAll("&quot;", '"')).transport,
    "stdio",
  );
  const file = { name: path, resourceUri: uri };
  const entrypoint = await client.callTool({
    name: "open_workflow_file",
    arguments: { file },
  });
  assert.equal(entrypoint.isError, undefined);
  const homeResult = await client.callTool({
    name: "open_github_actions_workflow_home",
    arguments: {},
  });
  assert.equal(homeResult.structuredContent.kind, "workspace-home");
  const generatedPath = ".github/workflows/guided-check.yml";
  const generatedSource = source
    .replace("Project checks", "Guided check")
    .replace("workflow_dispatch", "push");
  const generated = await client.callTool({
    name: "open_workflow_builder",
    arguments: { path: generatedPath, source: generatedSource },
  });
  assert.equal(generated.structuredContent.view, "source");
  assert.equal(generated._meta.workflowDocument.source, generatedSource);
  await assert.rejects(readFile(join(fixture, generatedPath)), {
    code: "ENOENT",
  });

  const host = `<!doctype html>
<title>Daggler local run QA host</title>
<iframe src="/widget" title="Daggler widget" style="width:100%;height:820px;border:0"></iframe>
<script>
  const frame = document.querySelector("iframe").contentWindow;
  const scene = new URL(location.href).searchParams;
  const nativeHome = scene.has("native-home");
  const send = (message) => frame.postMessage({ jsonrpc: "2.0", ...message }, location.origin);
  window.repairMessages = [];
  addEventListener("message", async ({ origin, source: sender, data: { id, method, params } }) => {
    if (origin !== location.origin || sender !== frame) return;
    if (method === "ui/initialize") {
      send({ id, result: {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "Daggler QA", version: "1.0.0" },
        hostCapabilities: {
          serverResources: {},
          message: { text: {} },
          experimental: { "openai/resource": {}, "openai/message": {} },
        },
        hostContext: {
          theme: "dark",
          displayMode: nativeHome ? "fullscreen" : "inline",
          availableDisplayModes: nativeHome ? ["fullscreen"] : ["inline"],
          ...(nativeHome && { "openai/deepLink": { url: "/" } }),
        },
      } });
    }
    if (method === "ui/notifications/initialized" && !nativeHome) {
      if (scene.has("generated")) {
        send({ method: "ui/notifications/tool-result", params: ${JSON.stringify(generated)} });
      } else if (scene.has("home")) {
        send({ method: "ui/notifications/tool-result", params: ${JSON.stringify(homeResult)} });
      } else {
        send({ method: "ui/notifications/tool-input", params: { arguments: { file: ${JSON.stringify(file)} } } });
        send({ method: "ui/notifications/tool-result", params: ${JSON.stringify(entrypoint)} });
      }
    }
    if (method === "resources/read" && params.uri === ${JSON.stringify(uri)}) {
      send({ id, result: { contents: [{ uri: ${JSON.stringify(uri)}, text: ${JSON.stringify(source)}, _meta: { "openai/resource": { writable: false } } }] } });
    }
    if (method === "ui/message") {
      window.repairMessages.push(params);
      send({ id, result: {} });
    }
    if (method === "tools/call") {
      const result = await window.callPackagedTool(params);
      send({ id, result });
    }
  });
</script>`;
  hostServer = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://localhost");
    if (pathname === "/widget") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        searchParams.has("missing-meta")
          ? widget.replace(/<meta name="daggler-environment"[^>]*>/, "")
          : widget,
      );
    } else if (pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        searchParams.has("native-home")
          ? host.replace('src="/widget"', 'src="/widget?missing-meta"')
          : host,
      );
    } else {
      response.writeHead(404).end();
    }
  });
  hostServer.listen(0, "127.0.0.1");
  await once(hostServer, "listening");
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1050, height: 850 },
  });
  page.setDefaultTimeout(20_000);
  const calls = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  const runHandles = [];
  await page.exposeFunction("callPackagedTool", async (params) => {
    calls.push(params.name);
    const result = await client.callTool(params);
    if (params.name === "execute_local_run")
      runHandles.push(result._meta?.runHandle);
    return result;
  });
  const hostUrl = `http://127.0.0.1:${hostServer.address().port}/`;
  await page.goto(hostUrl);
  const app = page.frameLocator('iframe[title="Daggler widget"]');
  await app.getByRole("button", { name: "Run", exact: true }).click();
  await app.getByRole("button", { name: /^Run locally/ }).click();
  const panel = app.getByRole("region", { name: "Local runner" });
  await panel.getByText(revision, { exact: true }).waitFor();
  await panel
    .getByText(createHash("sha256").update(source).digest("hex"), {
      exact: true,
    })
    .waitFor();
  assert.equal(calls.filter((name) => name === "prepare_local_run").length, 1);
  assert.ok(!calls.includes("execute_local_run"));
  await panel.getByRole("button", { name: "Run locally", exact: true }).click();
  const log = panel.getByLabel("Local run output");
  const info = log
    .locator(".local-run-log-line")
    .filter({ hasText: "| Workflow ready" });
  await info.locator('[data-level="info"]').waitFor();
  await panel
    .getByRole("status")
    .getByText("Running", { exact: true })
    .waitFor();
  assert.match(await info.textContent(), /Project checks\/Check · Run check/);
  const warning = log
    .locator(".local-run-log-line")
    .filter({ hasText: "Local warning proof" });
  await warning.locator('[data-level="warning"]').waitFor();
  const error = log
    .locator(".local-run-log-line")
    .filter({ hasText: "Local error annotation proof" });
  await error.locator('[data-level="error"]').waitFor();
  const stderr = log
    .locator(".local-run-log-line")
    .filter({ hasText: "| Local stderr proof" });
  await stderr.locator('[data-level="info"]').waitFor();
  await panel
    .getByRole("status")
    .getByText("Passed", { exact: true })
    .waitFor();
  const output = await log.textContent();
  assert.match(output, /\| Workflow ready/);
  assert.match(output, /Job succeeded/);
  assert.equal(calls.filter((name) => name === "execute_local_run").length, 1);
  assert.ok(calls.includes("get_local_run"));
  await panel
    .getByText(
      "Local results are available for the current and previous run in this paired session.",
    )
    .waitFor();
  await panel.getByRole("button", { name: "Review another run" }).click();
  await panel.getByRole("button", { name: "Run locally", exact: true }).click();
  await panel
    .getByRole("status")
    .getByText("Passed", { exact: true })
    .waitFor();
  assert.equal(runHandles.length, 2);
  assert.ok(runHandles.every((handle) => typeof handle === "string"));
  const [firstHandle, secondHandle] = runHandles;
  assert.notEqual(firstHandle, secondHandle);
  const oldResult = await client.callTool({
    name: "get_local_run",
    arguments: { runHandle: firstHandle },
  });
  assert.equal(oldResult.structuredContent?.status, "passed");
  assert.match(oldResult.structuredContent?.output, /Workflow ready/);
  assert.deepEqual(oldResult._meta?.source, {
    path,
    mode: "file",
    revision,
    sha256: createHash("sha256").update(source).digest("hex"),
  });
  const oldResultSummary = panel.getByText("Previous local run · Passed", {
    exact: true,
  });
  await oldResultSummary.click();
  await panel.getByLabel("Previous local run output").waitFor();
  assert.match(
    await panel.getByLabel("Previous local run output").textContent(),
    /Workflow ready/,
  );
  const callsBeforeNativeHome = calls.length;
  const checkout = app.getByRole("region", { name: "Paired checkout" });
  await page.goto(hostUrl + "?native-home");
  await checkout
    .getByRole("heading", { name: "acme/workflow-checks" })
    .waitFor();
  await checkout
    .getByText("Local checkout · " + branch, { exact: true })
    .waitFor();
  const fileItem = checkout.getByRole("button", {
    name: "project-checks.yml",
    exact: true,
  });
  await fileItem.waitFor();
  assert.equal(
    calls
      .slice(callsBeforeNativeHome)
      .filter((name) => name === "get_workflow_environment").length,
    1,
  );
  await checkout
    .getByRole("combobox", { name: "Branch" })
    .selectOption("refs/remotes/origin/qa");
  await fileItem.click();
  await app
    .getByRole("heading", { name: "project-checks.yml", exact: true })
    .waitFor();
  await page.goto(hostUrl + "?home");
  await checkout
    .getByRole("heading", { name: "acme/workflow-checks" })
    .waitFor();
  await checkout
    .getByText(`Local checkout · ${branch}`, { exact: true })
    .waitFor();
  await checkout
    .getByRole("button", { name: "project-checks.yml", exact: true })
    .waitFor();
  await app.getByRole("button", { name: "New workflow", exact: true }).click();
  const form = app.getByRole("dialog");
  await form.getByLabel("Workflow filename").fill("paired-new.yml");
  await form
    .getByRole("button", { name: "Review workflow", exact: true })
    .click();
  const createFile = app.getByRole("button", {
    name: "Create file",
    exact: true,
  });
  await createFile.waitFor();
  const runMenu = app.getByRole("button", { name: "Run", exact: true });
  await runMenu.click();
  const runLocal = app.getByRole("button", { name: /^Run locally/ });
  assert.equal(await runLocal.isEnabled(), true);
  assert.match(await runLocal.innerText(), /Unsaved draft/);
  assert.equal(
    await app.getByRole("button", { name: /^Simulate/ }).isEnabled(),
    true,
  );
  await runMenu.press("Escape");
  await app.getByRole("button", { name: "Back", exact: true }).click();
  const pending = app.getByRole("region", { name: "Unsaved workflow" });
  await pending.getByRole("heading", { name: "paired-new.yml" }).waitFor();
  assert.ok(!calls.includes("create_local_workflow_file"));
  await pending.getByRole("button", { name: "Continue editing" }).click();
  await createFile.click();
  await app
    .getByRole("alert")
    .filter({ hasText: "Created .github/workflows/paired-new.yml" })
    .waitFor();
  await runMenu.click();
  assert.equal(await runLocal.isEnabled(), true);
  await runMenu.press("Escape");
  assert.match(
    await readFile(join(fixture, ".github/workflows/paired-new.yml"), "utf8"),
    /Workflow ready/,
  );
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await checkout
    .getByRole("button", { name: "paired-new.yml", exact: true })
    .waitFor();
  assert.equal(await pending.count(), 0);
  await checkout
    .getByRole("button", { name: "project-checks.yml", exact: true })
    .click();
  await app.getByRole("heading", { name: "project-checks.yml" }).waitFor();
  const editor = app.getByRole("textbox", { name: "Workflow YAML" });
  await editor.waitFor();
  const fix = app.getByRole("button", {
    name: "Fix and save with GPT",
    exact: true,
  });
  assert.equal(await fix.count(), 0);

  const broken = [
    source.trimEnd(),
    "  report:",
    "    name: Report",
    "    needs: missing",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo report}]",
    "",
  ].join("\n");
  const workingFile = join(fixture, path);
  const lint = app.getByRole("button", { name: "Lint", exact: true });
  const diagnostics = app.locator('details[aria-label="Diagnostics"]');
  const finding = diagnostics.getByText(/unknown prerequisite/);
  await editor.fill(broken);
  await lint.press("Enter");
  await finding.waitFor();
  assert.equal(await fix.count(), 0);
  assert.equal(await readFile(workingFile, "utf8"), source);
  await editor.fill(source);
  if ((await lint.getAttribute("aria-expanded")) !== "true")
    await lint.press("Enter");
  await app
    .getByRole("region", { name: "Lint results" })
    .getByText("No lint issues")
    .waitFor();
  await finding.waitFor({ state: "hidden" });

  await writeFile(workingFile, broken);
  await finding.waitFor();
  await fix.click();
  await app.getByText("Follow-up sent to chat.", { exact: true }).waitFor();
  const messages = await page.evaluate(() => window.repairMessages);
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message.role, "user");
  assert.deepEqual(message._meta["openai/message"], {
    target: "active",
    send: true,
  });
  assert.match(
    message.content[0].text,
    /^Fix the saved GitHub Actions workflow/,
  );
  assert.ok(message.content[0].text.includes(workingFile));
  assert.equal(await readFile(workingFile, "utf8"), broken);
  assert.equal(calls.includes("save_local_workflow"), false);
  assert.equal(
    calls.some((name) => /^create_.*draft$/.test(name)),
    false,
  );

  await app.getByRole("button", { name: "Graph", exact: true }).click();
  await app.getByRole("group", { name: "Inspect Report job" }).waitFor();
  const edge = app.getByLabel("Dependency from check to report", {
    exact: true,
  });
  assert.equal(await edge.count(), 0);
  const snapshot = await client.callTool({
    name: "inspect_local_workflow",
    arguments: { path },
  });
  assert.equal(snapshot.isError, undefined);
  const edit = await client.callTool({
    name: "edit_local_workflow",
    arguments: {
      path,
      expectedVersion: snapshot.structuredContent.version,
      commands: [
        { type: "job.removeNeed", jobId: "report", need: "missing" },
        { type: "job.addNeed", jobId: "report", need: "check" },
      ],
    },
  });
  assert.equal(edit.isError, undefined);
  assert.equal(edit.structuredContent.changed, true);
  await fix.waitFor({ state: "hidden" });
  await edge.waitFor({ state: "visible" });
  assert.ok(calls.includes("read_local_workflow"));

  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await editor.waitFor();
  const diskSource = await readFile(workingFile, "utf8");
  const buffer = diskSource.replace("echo report", "echo unsaved browser edit");
  await editor.fill(buffer);
  const nextEdit = await client.callTool({
    name: "edit_local_workflow",
    arguments: {
      path,
      expectedVersion: edit.structuredContent.version,
      commands: [
        { type: "job.setRunner", jobId: "report", runsOn: "ubuntu-24.04" },
      ],
    },
  });
  assert.equal(nextEdit.isError, undefined);
  const conflict = app.getByRole("region", { name: "External file change" });
  await conflict.getByLabel("Latest file to current buffer").waitFor();
  assert.match(await editor.textContent(), /unsaved browser edit/);
  assert.doesNotMatch(await editor.textContent(), /ubuntu-24.04/);
  assert.match(await readFile(workingFile, "utf8"), /ubuntu-24.04/);
  await conflict.getByRole("button", { name: "Use latest file" }).click();
  await conflict.waitFor({ state: "hidden" });

  const picker = app.locator(".local-file-picker");
  await picker.locator("summary").click();
  await picker.getByLabel("Branch").selectOption("refs/remotes/origin/qa");
  await picker.getByLabel("Workflow file").selectOption(path);
  await app.getByRole("heading", { name: "project-checks.yml" }).waitFor();
  await app.getByRole("button", { name: "Run", exact: true }).click();
  const historicalRunMenu = app.getByRole("group", { name: "Run destination" });
  await historicalRunMenu.getByRole("button", { name: /^Simulate/ }).waitFor();
  assert.equal(
    await historicalRunMenu
      .getByRole("button", { name: /^Run locally/ })
      .count(),
    0,
  );
  await page.goto(hostUrl + "?generated");
  await app.getByRole("heading", { name: "guided-check.yml" }).waitFor();
  const proposed = app.getByRole("textbox", { name: "Workflow YAML" });
  assert.match(await proposed.textContent(), /on: push/);
  const revisedSource = generatedSource
    .replace("on: push", "on: pull_request")
    .replace("Workflow ready", "Reviewed command");
  await proposed.fill(revisedSource);
  await assert.rejects(readFile(join(fixture, generatedPath)), {
    code: "ENOENT",
  });
  const countCalls = (tool) => calls.filter((name) => name === tool).length;
  const preparedBefore = countCalls("prepare_local_run");
  const executedBefore = countCalls("execute_local_run");
  const savedBefore = countCalls("create_local_workflow_file");
  await runMenu.click();
  await runLocal.click();
  await panel
    .getByText(`${generatedPath} · Unsaved draft`, { exact: true })
    .waitFor();
  await panel
    .getByText(createHash("sha256").update(revisedSource).digest("hex"), {
      exact: true,
    })
    .waitFor();
  assert.equal(countCalls("prepare_local_run"), preparedBefore + 1);
  assert.equal(countCalls("execute_local_run"), executedBefore);
  await panel.getByRole("button", { name: "Run locally", exact: true }).click();
  await panel
    .getByLabel("Local run output")
    .locator(".local-run-log-line")
    .filter({ hasText: "| Reviewed command" })
    .waitFor();
  await panel
    .getByRole("status")
    .getByText("Passed", { exact: true })
    .waitFor();
  assert.equal(countCalls("execute_local_run"), executedBefore + 1);
  assert.equal(countCalls("create_local_workflow_file"), savedBefore);
  const evictedRun = await client.callTool({
    name: "get_local_run",
    arguments: { runHandle: firstHandle },
  });
  assert.equal(evictedRun.isError, true);
  assert.match(JSON.stringify(evictedRun.content), /latest two results/);
  const retainedRun = await client.callTool({
    name: "get_local_run",
    arguments: { runHandle: secondHandle },
  });
  assert.equal(retainedRun.structuredContent?.status, "passed");
  assert.deepEqual(retainedRun._meta?.source, oldResult._meta?.source);
  assert.doesNotMatch(
    retainedRun.structuredContent?.output,
    /Reviewed command/,
  );
  const currentRun = await client.callTool({
    name: "get_local_run",
    arguments: { runHandle: runHandles.at(-1) },
  });
  assert.equal(currentRun.structuredContent?.status, "passed");
  assert.deepEqual(currentRun._meta?.source, {
    path: generatedPath,
    mode: "draft",
    revision,
    sha256: createHash("sha256").update(revisedSource).digest("hex"),
  });
  await assert.rejects(readFile(join(fixture, generatedPath)), {
    code: "ENOENT",
  });
  await app
    .getByRole("button", { name: "Create file", exact: true })
    .press("Enter");
  await app
    .getByRole("alert")
    .filter({ hasText: "Created " + generatedPath })
    .waitFor();
  assert.equal(
    await readFile(join(fixture, generatedPath), "utf8"),
    revisedSource,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Packaged stdio verified native-style Home, branch browsing, live act/Docker output and two-run evidence retention, paired file repair, and execution of exact edited draft YAML without creating a checkout file.",
  );
} finally {
  await browser?.close();
  await client.close();
  if (hostServer) await new Promise((resolve) => hostServer.close(resolve));
  await rm(fixture, { recursive: true, force: true });
}
