import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
    steps: [{ type: "run", name: "Run check", run: 'echo "Workflow ready"' }],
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
  const prepare = tools.find(({ name }) => name === "prepare_local_run");
  assert.deepEqual(prepare?._meta?.ui?.visibility, ["app"]);
  const { contents } = await client.readResource({
    uri: prepare._meta.ui.resourceUri,
  });
  const widget = contents[0].text;
  assert.match(widget, /"transport":"stdio"/);
  const file = { name: path, resourceUri: uri };
  const entrypoint = await client.callTool({
    name: "open_workflow_file",
    arguments: { file },
  });
  assert.equal(entrypoint.isError, undefined);

  const host = `<!doctype html>
<title>Daggler local run QA host</title>
<iframe src="/widget" title="Daggler widget" style="width:100%;height:820px;border:0"></iframe>
<script>
  const frame = document.querySelector("iframe").contentWindow;
  const send = (message) => frame.postMessage({ jsonrpc: "2.0", ...message }, location.origin);
  addEventListener("message", async ({ origin, source: sender, data: { id, method, params } }) => {
    if (origin !== location.origin || sender !== frame) return;
    if (method === "ui/initialize") {
      send({ id, result: {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "Daggler QA", version: "1.0.0" },
        hostCapabilities: { serverResources: {}, experimental: { "openai/resource": {} } },
        hostContext: { theme: "dark", displayMode: "inline", availableDisplayModes: ["inline"] },
      } });
    }
    if (method === "ui/notifications/initialized") {
      send({ method: "ui/notifications/tool-input", params: { arguments: { file: ${JSON.stringify(file)} } } });
      send({ method: "ui/notifications/tool-result", params: ${JSON.stringify(entrypoint)} });
    }
    if (method === "resources/read" && params.uri === ${JSON.stringify(uri)}) {
      send({ id, result: { contents: [{ uri: ${JSON.stringify(uri)}, text: ${JSON.stringify(source)}, _meta: { "openai/resource": { writable: false } } }] } });
    }
    if (method === "tools/call") {
      const result = await window.callPackagedTool(params);
      send({ id, result });
    }
  });
</script>`;
  hostServer = createServer((request, response) => {
    if (request.url === "/" || request.url === "/widget") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(request.url === "/widget" ? widget : host);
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
  await page.exposeFunction("callPackagedTool", async (params) => {
    calls.push(params.name);
    return client.callTool(params);
  });
  await page.goto(`http://127.0.0.1:${hostServer.address().port}/`);
  const app = page.frameLocator('iframe[title="Daggler widget"]');
  await app.getByRole("button", { name: "Run locally", exact: true }).click();
  const panel = app.getByRole("region", { name: "Local runner" });
  await panel.getByRole("button", { name: "Review local run" }).click();
  await panel.getByText(revision, { exact: true }).waitFor();
  await panel
    .getByText(createHash("sha256").update(source).digest("hex"), {
      exact: true,
    })
    .waitFor();
  assert.ok(calls.includes("prepare_local_run"));
  assert.ok(!calls.includes("execute_local_run"));
  await panel.getByRole("button", { name: "Run locally", exact: true }).click();
  await panel.getByText("Passed", { exact: true }).waitFor();
  const output = await panel.getByLabel("Local run output").textContent();
  assert.match(output, /\| Workflow ready/);
  assert.match(output, /Job succeeded/);
  assert.equal(calls.filter((name) => name === "execute_local_run").length, 1);
  assert.ok(calls.includes("get_local_run"));
  assert.deepEqual(errors, []);
  console.log(
    "Packaged stdio widget reviewed and ran the default Single command starter in local Docker.",
  );
} finally {
  await browser?.close();
  await client.close();
  if (hostServer) await new Promise((resolve) => hostServer.close(resolve));
  await rm(fixture, { recursive: true, force: true });
}
