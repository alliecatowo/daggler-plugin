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
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
      - run: npm test
  deploy:
    name: Deploy
    needs: build
    runs-on: ubuntu-latest
    steps:
      - run: echo deploy
`;

const tokenA = "A".repeat(43);
const handleA = "H".repeat(43);
const sha = "a".repeat(40);
const approvalId = "11111111-1111-4111-8111-111111111111";
const draftId = "22222222-2222-4222-8222-222222222222";

const hostPage = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Simulated Claude Host</title></head>
  <body>
    <iframe id="app" title="Daggler Claude App" src="/widget" style="width:1200px;height:860px;border:0"></iframe>
    <script>
      window.mcpLog = [];
      window.theme = "light";
      let localPolls = 0;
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
      window.pushToolResult = (result) => {
        send({ method: "ui/notifications/tool-result", params: result });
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
                sourceKind: "provided",
                path: ".github/workflows/ci.yml",
                localOrigin: { ref: null, branch: "main", revision: ${JSON.stringify(sha)} }
              },
              _meta: {
                source: ${JSON.stringify(sampleWorkflow)},
                fileVersion: "etag-1",
                filePath: "/repo/.github/workflows/ci.yml"
              }
            }
          });
        } else if (msg.method === "tools/call") {
          const { name, arguments: args } = msg.params || {};
          if (name === "get_workflow_environment") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  transport: "stdio",
                  localRun: true,
                  githubAvailable: true,
                  actionlint: { available: true, version: "1.7.12" }
                }
              }
            });
          } else if (name === "lint_workflow_actionlint") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  revision: args.revision,
                  version: "1.7.12",
                  diagnostics: [
                    { code: "actionlint/test-note", severity: "info", message: "Checked with actionlint", line: 1, column: 1 }
                  ]
                }
              }
            });
          } else if (name === "list_local_workflows") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  repository: "acme/demo",
                  branch: "main",
                  branches: ["refs/heads/main"],
                  paths: [".github/workflows/ci.yml"],
                  revision: ${JSON.stringify(sha)}
                }
              }
            });
          } else if (name === "open_local_workflow") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  sourceKind: "provided",
                  path: args.path,
                  localOrigin: { ref: null, branch: "main", revision: ${JSON.stringify(sha)} }
                },
                _meta: { source: ${JSON.stringify(sampleWorkflow)}, fileVersion: "etag-1" }
              }
            });
          } else if (name === "read_local_workflow") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: { path: args.path },
                _meta: { source: ${JSON.stringify(sampleWorkflow)}, fileVersion: "etag-1" }
              }
            });
          } else if (name === "save_local_workflow") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: { outcome: "saved", path: args.path },
                _meta: { source: args.source, fileVersion: "etag-2" }
              }
            });
          } else if (name === "prepare_local_run") {
            send({
              id: msg.id,
              result: {
                content: [{ type: "text", text: "Ready" }],
                structuredContent: { kind: "local-run-review" },
                _meta: {
                  approvalToken: ${JSON.stringify(tokenA)},
                  expiresAt: Date.now() + 60000,
                  target: {
                    path: args.path,
                    mode: args.draft ? "draft" : "file",
                    workspace: "/repo",
                    revision: ${JSON.stringify(sha)},
                    sha256: "b".repeat(64),
                    image: "node:24-bookworm-slim",
                    event: "push",
                    jobs: ["build"]
                  }
                }
              }
            });
          } else if (name === "execute_local_run") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  kind: "local-run",
                  evidence: "local-act",
                  status: "running",
                  output: "Starting build..."
                },
                _meta: { runHandle: ${JSON.stringify(handleA)} }
              }
            });
          } else if (name === "get_local_run") {
            localPolls += 1;
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  kind: "local-run",
                  evidence: "local-act",
                  status: "passed",
                  output: "Starting build...\\nAll tests passed."
                },
                _meta: { runHandle: ${JSON.stringify(handleA)} }
              }
            });
          } else if (name === "get_job_log") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  kind: "github-job-log",
                  evidence: "github-actions",
                  repository: { owner: "acme", name: "demo" },
                  run: {
                    id: 99, runNumber: 12, name: "CI", status: "completed",
                    conclusion: "failure", branch: "main", headSha: ${JSON.stringify(sha)},
                    attempt: 1, url: "https://github.com/acme/demo/actions/runs/99",
                    createdAt: "2026-12-30T10:00:00Z", updatedAt: "2026-12-30T10:01:00Z"
                  },
                  job: { id: 5, name: "Build", status: "completed", conclusion: "failure", steps: [] },
                  log: {
                    scope: "job",
                    stepNumber: null,
                    truncated: false,
                    lines: [
                      { number: 1, text: "npm ci" },
                      { number: 2, text: "##[error]Assertion failed" }
                    ]
                  }
                }
              }
            });
          } else if (name === "review_workflow_draft") {
            send({
              id: msg.id,
              result: {
                content: [],
                structuredContent: {
                  sourceKind: "draft",
                  draftId: args.draftId,
                  path: ".github/workflows/ci.yml",
                  revision: args.expectedRevision,
                  accepted: args.decision === "accept"
                },
                _meta: { source: ${JSON.stringify(sampleWorkflow)}, diff: "+name: Updated" }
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

  // Graph + Add Job + Inspector + Add Step + Move Step + Remove Job
  await app.getByRole("button", { name: "+ Add job" }).click();
  await app.getByRole("complementary", { name: "Add job" }).waitFor();
  await app.getByRole("button", { name: "Add job to workflow" }).click();
  await app.getByRole("group", { name: "Inspect Verify job" }).waitFor();
  await app.getByRole("group", { name: "Inspect Verify job" }).click();
  const inspector = app.getByRole("complementary", { name: "Job details" });
  await inspector.waitFor();
  await inspector.getByLabel("Shell command").fill("echo extra");
  await inspector.getByRole("button", { name: "Add step" }).click();
  await inspector.getByRole("button", { name: "Ask Claude about job" }).click();

  // Save updated local workflow file while Verify + extra step are dirty
  await app.getByRole("button", { name: "Save file" }).click();
  await app
    .getByRole("status")
    .filter({ hasText: "Saved to paired checkout." })
    .waitFor();

  await inspector.getByRole("button", { name: "Remove job" }).click();
  await inspector.getByRole("button", { name: "Confirm removal" }).click();

  // Blocks view
  await app.getByRole("button", { name: "Blocks", exact: true }).click();
  await app.getByRole("list", { name: "Workflow jobs" }).waitFor();

  // YAML Outline + Editor + Live actionlint badge
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await app.getByRole("complementary", { name: "YAML outline" }).waitFor();
  await app.getByRole("textbox", { name: "Workflow YAML" }).waitFor();
  await app.getByText("actionlint 1.7.12", { exact: true }).waitFor();

  // Typed Fields editor
  await app.getByRole("button", { name: "Fields", exact: true }).click();
  await app.getByRole("region", { name: "Workflow field editor" }).waitFor();
  await app
    .getByRole("searchbox", { name: "Find a field" })
    .fill("Registry credentials");
  await app
    .getByRole("navigation", { name: "Fields" })
    .getByRole("button", { name: /container\.credentials/i })
    .click();
  await app
    .getByLabel("Password secret reference")
    .fill("PLAINTEXT_NOT_SECRET");
  assert.equal(await app.getByLabel("YAML fragment").count(), 0);

  // Simulation
  await app.getByRole("button", { name: "Simulate", exact: true }).click();
  await app.getByRole("region", { name: "Event simulation" }).waitFor();
  await app.getByText("Triggered", { exact: true }).waitFor();

  // Diff
  await app.getByRole("button", { name: "Diff", exact: true }).click();
  await app.getByRole("region", { name: "Workflow diff" }).waitFor();

  // Local act runner: prepare -> execute -> poll passed
  await app.getByRole("button", { name: "Local run", exact: true }).click();
  await app.getByRole("button", { name: "Prepare local run" }).click();
  await app.getByRole("button", { name: "Confirm and run" }).waitFor();
  await app.getByRole("button", { name: "Confirm and run" }).click();
  await app.getByText("passed", { exact: true }).waitFor();

  // New Workflow modal
  await app.getByRole("button", { name: "New workflow" }).click();
  const dialog = app.getByRole("dialog", { name: "New workflow" });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Create workflow draft" }).click();
  await app.getByRole("heading", { name: "checks.yml" }).waitFor();
  await app.getByRole("button", { name: "Back" }).click();
  await app.getByRole("heading", { name: "ci.yml" }).waitFor();

  // GitHub draft review with expectedRevision + accept
  await page.evaluate((id) => {
    window.pushToolResult({
      content: [],
      structuredContent: {
        sourceKind: "draft",
        draftId: id,
        path: ".github/workflows/ci.yml",
        revision: 1,
        accepted: false,
      },
      _meta: { source: "name: Draft\non: push\n", diff: "+name: Draft" },
    });
  }, draftId);
  await app.getByRole("button", { name: "Diff", exact: true }).click();
  await app.getByRole("button", { name: "Accept draft" }).click();
  await app.getByText("Prepare publish", { exact: true }).waitFor();

  // Run approval preview via tool-result with _meta.approvalToken
  await page.evaluate(
    ({ id, token, sha }) => {
      window.pushToolResult({
        content: [],
        structuredContent: {
          kind: "github-run-action-preview",
          approvalId: id,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          target: {
            owner: "acme",
            repo: "demo",
            repositoryId: 1,
            workflowId: 2,
            ref: "refs/heads/main",
            headSha: sha,
            action: "rerun",
            runId: 9,
            attempt: 1,
          },
        },
        _meta: { approvalToken: token },
      });
    },
    { id: approvalId, token: tokenA, sha },
  );
  await app.getByRole("region", { name: "Run approval" }).waitFor();

  // Dark/light theme switching via MCP Apps host-context-changed
  await page.evaluate(() => window.setHostTheme("dark"));
  await app.locator(":root[data-theme='dark']").waitFor({ state: "attached" });
  await page.evaluate(() => window.setHostTheme("light"));
  await app.locator(":root[data-theme='light']").waitFor({ state: "attached" });

  // Verify standard MCP Apps RPCs were sent
  const methods = await page.evaluate(() =>
    window.mcpLog.map((m) => m.method).filter(Boolean),
  );
  const calledTools = await page.evaluate(() =>
    window.mcpLog
      .filter((m) => m.method === "tools/call")
      .map((m) => m.params?.name),
  );
  assert.ok(methods.includes("ui/initialize"));
  assert.ok(methods.includes("ui/notifications/initialized"));
  assert.ok(methods.includes("ui/message"));
  assert.ok(calledTools.includes("lint_workflow_actionlint"));
  assert.ok(calledTools.includes("save_local_workflow"));
  assert.ok(calledTools.includes("prepare_local_run"));
  assert.ok(calledTools.includes("execute_local_run"));
  assert.ok(calledTools.includes("get_local_run"));
  assert.ok(calledTools.includes("review_workflow_draft"));

  assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(
    consoleErrors,
    [],
    `Console errors: ${consoleErrors.join("; ")}`,
  );

  console.log(
    "Verified Claude MCP Apps widget end-to-end (authoring, outline, live actionlint, typed fields w/ secret guard, local save & act runner, draft review, run approval, Back history, Ask Claude, themes, zero window.openai).",
  );
} finally {
  await browser.close();
  server.closeAllConnections?.();
  server.close();
}
