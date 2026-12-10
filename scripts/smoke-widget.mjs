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

const approvalToken = "A".repeat(43);
const approvalId = "380bb270-e7b2-4e4b-9493-4dd91fd3b1c6";
const rerunTarget = {
  action: "rerun",
  owner: "sample",
  repo: "sandbox",
  repositoryId: 21,
  workflowId: 34,
  ref: "main",
  headSha: "1".repeat(40),
  runId: 89,
  attempt: 2,
};
const approval = {
  content: [],
  structuredContent: {
    kind: "github-run-action-preview",
    approvalId,
    expiresAt: "2099-01-01T00:00:00.000Z",
    target: rerunTarget,
  },
  _meta: { approvalToken },
};
const receipt = {
  content: [],
  structuredContent: {
    kind: "github-run-action-receipt",
    evidence: "github-actions",
    approvalId,
    status: "accepted",
    target: rerunTarget,
    githubStatus: 201,
    runId: 89,
    url: "https://github.com/sample/sandbox/actions/runs/89",
    observedAt: "2026-12-10T00:00:00.000Z",
    message: "GitHub accepted the rerun.",
  },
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
        hostCapabilities: {message: {text: {}}, experimental: {"openai/message": {}}},
        hostContext: {
          theme: "dark",
          displayMode: mode,
          availableDisplayModes: ["inline", "fullscreen"]
        }
      }});
    }
    if (method === "ui/notifications/initialized") {
      notify("ui/notifications/tool-result", query.has("approval")
        ? ${JSON.stringify(approval)}
        : {content: [], structuredContent: ${JSON.stringify(example)}});
    }
    if (method === "tools/call" && params.name === "confirm_run_action") {
      send({id, result: ${JSON.stringify(receipt)}});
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

  await page.goto(`${url}/?approval`);
  const review = app.getByRole("region", { name: "Approve sandbox action" });
  await review
    .getByRole("heading", { name: "Rerun sandbox workflow" })
    .waitFor();
  await review.getByText("89 · attempt 2").waitFor();
  await review.getByText(rerunTarget.headSha, { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  assert.equal(
    await app.getByRole("button", { name: "Ask ChatGPT" }).count(),
    0,
  );
  assert.ok(!(await review.textContent()).includes(approvalToken));

  const toolCalls = () =>
    page.evaluate(() =>
      window.requests
        .filter(({ method }) => method === "tools/call")
        .map(({ params }) => ({
          name: params.name,
          arguments: params.arguments,
        })),
    );
  assert.deepEqual(await toolCalls(), []);
  await review.getByRole("button", { name: "Confirm rerun" }).press("Enter");
  await app
    .getByRole("region", { name: "GitHub Actions receipt" })
    .getByRole("status")
    .getByText("GitHub accepted the rerun.")
    .waitFor();
  assert.deepEqual(await toolCalls(), [
    { name: "confirm_run_action", arguments: { approvalToken } },
  ]);
  assert.equal(await card.count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Verified inline cards, composer drafts, fullscreen, and dedicated sandbox approval and receipt.",
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
