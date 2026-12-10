import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { WORKFLOW_EXAMPLE } from "../packages/workflow/dist/example.js";

const widget = await readFile(
  new URL("../apps/chatgpt-ui/dist/index.html", import.meta.url),
  "utf8",
);
const example = {
  sourceKind: "example",
  path: ".github/workflows/ci.yml",
  source: WORKFLOW_EXAMPLE,
};

const hostHtml = `<!doctype html>
<title>Local MCP Apps test host</title>
<iframe src="/widget" title="Daggler widget" style="width:100%;height:720px;border:0"></iframe>
<script>
  const widget = document.querySelector("iframe").contentWindow;
  const send = (message) => widget.postMessage({jsonrpc: "2.0", ...message}, location.origin);
  const notify = (method, params) => send({method, params});
  const query = new URLSearchParams(location.search);
  const mode = query.get("mode") || "inline";
  const openFile = query.has("file");
  const fileUri = "host-resource://workflow-fixture";
  const fixture = ${JSON.stringify(example)};
  let fileText = fixture.source;
  let etag = "fixture-1";
  window.requests = [];
  window.setDisplayMode = (displayMode) => {
    notify("ui/notifications/host-context-changed", {displayMode});
  };
  window.addEventListener("message", (event) => {
    if (event.source !== widget || event.origin !== location.origin) return;
    const { id, method, params } = event.data;
    window.requests.push({method, params});
    if (method === "ui/initialize") {
      send({id, result: {
        protocolVersion: params.protocolVersion,
        hostInfo: {name: "Local MCP Apps test host", version: "1.0.0"},
        hostCapabilities: {
          message: {text: {}},
          ...(openFile && {serverResources: {}}),
          experimental: {"openai/message": {}, ...(openFile && {"openai/resource": {}})}
        },
        hostContext: {
          theme: "dark",
          displayMode: mode,
          availableDisplayModes: ["inline", "fullscreen"]
        }
      }});
    }
    if (method === "ui/notifications/initialized") {
      if (openFile) {
        notify("ui/notifications/tool-input", {
          arguments: {file: {name: fixture.path, resourceUri: fileUri}}
        });
      } else {
        notify("ui/notifications/tool-result", {content: [], structuredContent: fixture});
      }
    }
    if (method === "resources/read" && params.uri === fileUri) {
      send({id, result: {contents: [{
        uri: fileUri, text: fileText, _meta: {"openai/resource": {etag, writable: true}}
      }]}});
    }
    if (method === "openai/resources/write" && params.uri === fileUri) {
      if (params.ifMatch !== etag || etag === "fixture-2") {
        send({id, result: {outcome: "conflict", etag: "external-3"}});
      } else {
        fileText = params.text;
        etag = "fixture-2";
        send({id, result: {outcome: "saved", etag}});
      }
    }
    if (method === "ui/request-display-mode") send({id, result: {mode: params.mode}});
    if (method === "ui/message") send({id, result: {}});
  });
</script>`;

const server = createServer((request, response) => {
  const path = request.url?.split("?")[0];
  if (path !== "/" && path !== "/widget") {
    response.writeHead(404).end();
    return;
  }
  response
    .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    .end(path === "/widget" ? widget : hostHtml);
});

server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 640 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.goto(url);

  const app = page.frameLocator('iframe[title="Daggler widget"]');
  const card = app.getByRole("main", { name: "Daggler result" });
  const workspace = app.getByRole("group", { name: "Workflow view" });
  await card.getByRole("heading", { name: "Pull request checks" }).waitFor();
  assert.equal(await card.getAttribute("data-theme"), "dark");
  assert.equal(await workspace.count(), 0);

  await card.getByRole("button", { name: "Ask ChatGPT" }).click();
  await card.getByText("Follow-up added to your composer.").waitFor();
  const message = await page.evaluate(
    () => window.requests.find(({ method }) => method === "ui/message")?.params,
  );
  assert.equal(message._meta["openai/message"].send, false);
  assert.match(message.content[0].text, /example workflow/);

  await card.getByRole("button", { name: "Open workspace" }).click();
  await workspace.waitFor();
  const displayMode = await page.evaluate(
    () =>
      window.requests.find(({ method }) => method === "ui/request-display-mode")
        ?.params.mode,
  );
  assert.equal(displayMode, "fullscreen");
  await workspace.getByRole("button", { name: "YAML" }).click();
  await app
    .getByLabel("Workflow YAML")
    .getByText("name: Pull request checks", {
      exact: false,
    })
    .waitFor();

  await page.evaluate(() => window.setDisplayMode("inline"));
  await card.getByRole("button", { name: "Open workspace" }).waitFor();

  await page.goto(`${url}/?mode=fullscreen`);
  await workspace.waitFor();
  assert.equal(await card.count(), 0);

  const buildJob = app.getByRole("group", { name: "Inspect Build job" });
  await buildJob.click();
  const removeJob = app.getByRole("button", {
    name: "Remove job",
    exact: true,
  });
  const review = app.getByRole("region", { name: "Review job removal" });
  await removeJob.click();
  await review
    .getByText("The draft will also remove this prerequisite from test.")
    .waitFor();
  await review.getByRole("button", { name: "Cancel" }).click();
  await buildJob.waitFor();
  await removeJob.click();
  await review.getByRole("button", { name: "Confirm removal" }).press("Enter");
  const removalDiff = await app.getByLabel("Unified workflow diff").innerText();
  assert.match(removalDiff, /-  build:/);
  assert.match(removalDiff, /[+].*needs: \[\]/);
  await workspace.getByRole("button", { name: "Graph", exact: true }).click();
  assert.equal(await buildJob.count(), 0);

  await page.goto(`${url}/?mode=fullscreen&file`);
  await app.getByRole("heading", { name: "Pull request checks" }).waitFor();
  const graph = workspace.getByRole("button", { name: "Graph", exact: true });
  const diff = workspace.getByRole("button", { name: "Diff", exact: true });
  const save = app.getByRole("button", { name: "Save file", exact: true });
  await app.getByRole("button", { name: "Add job", exact: true }).click();
  await app.getByLabel("Job ID").fill("save_fixture");
  await app.getByLabel("Command", { exact: true }).fill("echo first save");
  await app
    .getByRole("button", { name: "Add job", exact: true })
    .last()
    .click();
  await diff.click();
  await save.click();
  await app.getByText("This revision has no source changes.").waitFor();

  await graph.click();
  await app.getByRole("button", { name: "Edit step 1: Step 1" }).click();
  await app.getByLabel("Command", { exact: true }).fill("echo second save");
  await app.getByRole("button", { name: "Save step" }).click();
  await diff.click();
  await save.click();
  await app
    .getByRole("alert")
    .filter({ hasText: "This file changed outside Daggler" })
    .waitFor();
  const localDiff = await app.getByLabel("Unified workflow diff").innerText();
  assert.match(localDiff, /-.*echo first save/);
  assert.match(localDiff, /[+].*echo second save/);
  const writes = await page.evaluate(() =>
    window.requests
      .filter(({ method }) => method === "openai/resources/write")
      .map(({ params }) => params),
  );
  assert.deepEqual(
    writes.map(({ ifMatch }) => ifMatch),
    ["fixture-1", "fixture-2"],
  );
  assert.ok(
    writes.every(({ uri }) => uri === "host-resource://workflow-fixture"),
  );
  assert.equal(
    await page.evaluate(() =>
      window.requests.some(({ method }) =>
        method.includes("update-model-context"),
      ),
    ),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Verified inline cards, composer drafts, fullscreen workflow, and revision-guarded YAML saves.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
