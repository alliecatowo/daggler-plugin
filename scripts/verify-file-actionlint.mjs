import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createDesignServer } from "./preview-design.mjs";

const server = createDesignServer();
const browser = await chromium.launch();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const revisions = [];
  page.on("response", async (response) => {
    if (
      !response.url().includes("/fixture/draft-tool") ||
      response.request().postDataJSON()?.name !== "lint_workflow_actionlint"
    )
      return;
    const report = (await response.json()).structuredContent;
    if (report) revisions.push(report);
  });
  await page.goto(
    "http://127.0.0.1:" + server.address().port + "/live/?scene=file",
  );
  const app = page.frameLocator("iframe");
  const buffer = app.locator(".cm-content[contenteditable=true]");
  await buffer.waitFor();
  assert.equal(
    await app
      .locator('meta[name="daggler-environment"]')
      .evaluate((e) => JSON.parse(e.content).actionlint.available),
    true,
    "This verification requires actionlint 1.7.12",
  );
  const valid =
    "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: [{run: echo pass}]";
  const invalid = valid.replace("    steps:", "    banana: true\n    steps:");
  await buffer.fill(invalid);
  const finding = app.getByRole("group", { name: "Current lint finding" });
  await finding.getByText(/unexpected key "banana"/).waitFor();
  await finding.getByRole("button", { name: "Line 6" }).click();
  assert.ok(await app.locator(".cm-lintRange-error").count());
  assert.ok(
    revisions.some((r) =>
      r.diagnostics.some(
        (d) =>
          d.code === "actionlint/syntax-check" &&
          d.line === 6 &&
          d.column === 5,
      ),
    ),
  );
  await buffer.fill(valid);
  await app.getByRole("button", { name: "Lint", exact: true }).click();
  await app
    .getByRole("button", { name: "Run actionlint", exact: true })
    .click();
  await app
    .getByRole("region", { name: "actionlint" })
    .getByText(/Checked revision .* · 0 findings/)
    .waitFor();
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await app
    .getByRole("region", { name: "YAML editor" })
    .getByText(/(?:Lint clean|Daggler checks clean)/)
    .waitFor();
  assert.equal(await app.locator(".cm-lintRange-error").count(), 0);
  assert.ok(revisions.at(-1).revision > revisions.at(0).revision);
  console.log(
    "Compiled file editor and real MCP actionlint verified on unsaved YAML, including line 6, column 5, navigation, revision change, and clearing the finding.",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
