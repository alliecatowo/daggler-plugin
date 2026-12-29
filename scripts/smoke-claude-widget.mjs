import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const htmlPath = fileURLToPath(
  new URL("../apps/claude-ui/dist/index.html", import.meta.url),
);
const widgetHtml = await readFile(htmlPath, "utf8");

// Allow @daggler/workflow's AGENT001-003 rule reference to openai/codex-action.
assert.doesNotMatch(
  widgetHtml,
  /@openai\/|window\.openai|\bopenai\/(?!codex-action\b)|chatgpt/i,
  "Claude widget HTML must contain zero OpenAI or ChatGPT references",
);

const sampleWorkflow = `name: Claude CI
on:
  push:
    branches: [main]
jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm test
  deploy:
    name: Deploy
    needs: build
    runs-on: ubuntu-latest
    steps:
      - run: echo deploy
`;

const hostPage = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Simulated Claude Host</title></head>
  <body>
    <iframe id="app" title="Daggler Claude App" src="/widget" style="width:1200px;height:820px;border:0"></iframe>
    <script>
      window.mcpLog = [];
      window.theme = "light";
      const frame = document.getElementById("app");
      function send(msg) {
        frame.contentWindow.postMessage({ jsonrpc: "2.0", ...msg }, "*");
      }
      window.setHostTheme = (theme) => {
        window.theme = theme;
        send({
          method: "ui/notifications/host-context-changed",
          params: {
            theme,
            styles: {
              variables: {
                "--color-background-primary": theme === "dark" ? "#1c1b18" : "#faf9f5",
                "--color-text-primary": theme === "dark" ? "#f5f4ef" : "#141413"
              }
            }
          }
        });
      };
      window.addEventListener("message", (event) => {
        const msg = event.data;
        if (!msg || msg.jsonrpc !== "2.0") return;
        window.mcpLog.push(msg);
        if (msg.method === "ui/initialize") {
          send({
            id: msg.id,
            result: {
              protocolVersion: "2026-01-26",
              hostInfo: { name: "claude-simulated-host", version: "1.0.0" },
              hostCapabilities: {
                openLinks: {},
                serverTools: { listChanged: false },
                updateModelContext: { text: {} }
              },
              hostContext: {
                theme: window.theme,
                displayMode: "inline",
                availableDisplayModes: ["inline", "fullscreen"],
                styles: {
                  variables: {
                    "--color-background-primary": "#faf9f5",
                    "--color-text-primary": "#141413"
                  }
                }
              }
            }
          });
        } else if (msg.method === "ui/notifications/initialized") {
          send({
            method: "ui/notifications/tool-result",
            params: {
              content: [{ type: "text", text: "Opened workflow" }],
              structuredContent: {
                sourceKind: "example",
                path: ".github/workflows/ci.yml",
                source: ${JSON.stringify(sampleWorkflow)}
              }
            }
          });
        } else if (msg.method === "tools/call") {
          if (msg.params?.name === "get_workflow_environment") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  transport: "stdio",
                  localRun: false,
                  githubAvailable: false,
                  actionlint: { available: false }
                }
              }
            });
          } else {
            send({ id: msg.id, result: { content: [], structuredContent: {} } });
          }
        } else if (
          msg.method === "ui/message" ||
          msg.method === "ui/update-model-context" ||
          msg.method === "ui/open-link"
        ) {
          send({ id: msg.id, result: {} });
        } else if (msg.method === "ui/request-display-mode") {
          send({ id: msg.id, result: { mode: msg.params?.mode ?? "inline" } });
        }
      });
    </script>
  </body>
</html>`;

const server = createServer((req, res) => {
  if (req.url === "/widget") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(widgetHtml);
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(hostPage);
});

const browser = await chromium.launch();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await page.goto(url);
  const app = page.frameLocator('iframe[title="Daggler Claude App"]');
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();
  assert.equal(
    await app.getByText("Claude MCP", { exact: true }).isVisible(),
    true,
  );
  assert.equal(await page.evaluate(() => "openai" in window), false);

  // Graph view + inspector
  await app.getByRole("group", { name: "Inspect Build job" }).click();
  await app.getByRole("complementary", { name: "Job details" }).waitFor();
  await app.getByRole("button", { name: "Ask Claude about job" }).click();

  // Blocks view
  await app.getByRole("button", { name: "Blocks", exact: true }).click();
  await app.getByRole("list", { name: "Workflow jobs" }).waitFor();

  // YAML editor + diagnostics + selection context
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await app.getByRole("textbox", { name: "Workflow YAML" }).waitFor();
  await app.locator("details.d-diagnostics").waitFor();

  // Fields editor
  await app.getByRole("button", { name: "Fields", exact: true }).click();
  await app.getByRole("region", { name: "Workflow field editor" }).waitFor();

  // Simulation
  await app.getByRole("button", { name: "Simulate", exact: true }).click();
  await app.getByRole("region", { name: "Event simulation" }).waitFor();
  await app.getByText("Triggered", { exact: true }).waitFor();

  // Diff
  await app.getByRole("button", { name: "Diff", exact: true }).click();
  await app.getByRole("region", { name: "Workflow diff" }).waitFor();

  // Dark/light theme switching via MCP Apps host-context-changed
  await page.evaluate(() => window.setHostTheme("dark"));
  await app.locator(":root[data-theme='dark']").waitFor({ state: "attached" });
  await page.evaluate(() => window.setHostTheme("light"));
  await app.locator(":root[data-theme='light']").waitFor({ state: "attached" });

  // Verify standard MCP Apps RPCs were sent
  const methods = await page.evaluate(() =>
    window.mcpLog.map((m) => m.method).filter(Boolean),
  );
  assert.ok(methods.includes("ui/initialize"));
  assert.ok(methods.includes("ui/notifications/initialized"));
  assert.ok(methods.includes("ui/message"));

  assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(
    consoleErrors,
    [],
    `Console errors: ${consoleErrors.join("; ")}`,
  );

  console.log(
    "Verified Claude MCP Apps widget in simulated host (zero window.openai, Graph, Blocks, YAML, Fields, Simulate, Diff, Ask Claude, theme switching).",
  );
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
