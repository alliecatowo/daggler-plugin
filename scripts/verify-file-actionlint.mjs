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
  const diagnostics = app.locator('details[aria-label="Diagnostics"]');
  const lint = app.getByRole("button", { name: "Lint", exact: true });
  const openLint = async () => {
    if ((await lint.getAttribute("aria-expanded")) !== "true")
      await lint.press("Enter");
  };
  const find = (message) =>
    diagnostics.getByRole("button").filter({ hasText: message });
  await openLint();
  await find(/unexpected key "banana"/).waitFor();
  const firstIssue = app.getByRole("button", {
    name: "Go to first actionlint issue",
    exact: true,
  });
  await firstIssue.click();
  assert.ok(await app.locator(".cm-lintRange-error").count());
  assert.ok(
    await buffer.evaluate((node) =>
      node.contains(node.ownerDocument.activeElement),
    ),
  );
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
  await openLint();
  await diagnostics
    .getByRole("button", { name: "Preview fix", exact: true })
    .click();
  const removeUnknownKey = page.waitForResponse((response) => {
    if (!response.url().includes("/fixture/draft-tool")) return false;
    const request = response.request().postDataJSON();
    return (
      request?.name === "lint_workflow_actionlint" &&
      request.arguments?.source === valid
    );
  });
  await diagnostics
    .getByRole("button", { name: "Apply to draft", exact: true })
    .click();
  assert.deepEqual(
    (await (await removeUnknownKey).json()).structuredContent.diagnostics,
    [],
  );
  assert.doesNotMatch(await buffer.textContent(), /banana/);
  const sample = [
    "name: CI",
    "on: push",
    "permissions: {contents: read}",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: 22",
    "      - run: npm ci",
  ].join("\n");
  await buffer.fill(sample);
  await openLint();
  await find(/cache/i).waitFor();
  await find(/unexpected key "banana"/).waitFor({ state: "hidden" });
  await find(/cache/i).click();
  await buffer
    .locator(".cm-line")
    .filter({ hasText: "actions/setup-node@v4" })
    .waitFor();
  await buffer.fill(
    sample.replace(
      "node-version: 22",
      "node-version: 22\n          cache: npm",
    ),
  );
  await find(/cache/i).waitFor({ state: "hidden" });
  const recheck = page.waitForResponse((response) => {
    if (!response.url().includes("/fixture/draft-tool")) return false;
    const request = response.request().postDataJSON();
    return (
      request?.name === "lint_workflow_actionlint" &&
      request.arguments?.source === valid
    );
  });
  await buffer.fill(valid);
  await app.getByRole("button", { name: "Graph", exact: true }).click();
  const checked = (await (await recheck).json()).structuredContent;
  assert.deepEqual(checked.diagnostics, []);
  assert.ok(checked.revision > revisions.at(0).revision);
  await openLint();
  await app
    .getByRole("region", { name: "Lint results" })
    .getByText("No lint issues")
    .waitFor();
  assert.equal(
    await app
      .getByRole("button", { name: "Run actionlint", exact: true })
      .count(),
    0,
  );
  assert.equal(await firstIssue.count(), 0);
  await lint.press("Escape");
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  await buffer.waitFor();
  assert.equal(await app.locator(".cm-lintRange-error").count(), 0);
  await app.getByRole("button", { name: "Diff", exact: true }).click();
  await app.getByRole("button", { name: "Save file", exact: true }).click();
  await app.getByText("Saved through the host.", { exact: true }).waitFor();
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  const missingNeed = valid.replace(
    "    steps:",
    "    needs: missing # retain this note\n    steps:",
  );
  await buffer.fill(missingNeed);
  await openLint();
  await diagnostics
    .getByRole("button", { name: "Preview fix", exact: true })
    .click();
  const repairedLint = page.waitForResponse((response) => {
    if (!response.url().includes("/fixture/draft-tool")) return false;
    const request = response.request().postDataJSON();
    return (
      request?.name === "lint_workflow_actionlint" &&
      request.arguments?.source === missingNeed.replace("needs: missing ", "")
    );
  });
  await diagnostics
    .getByRole("button", { name: "Apply to draft", exact: true })
    .click();
  assert.deepEqual(
    (await (await repairedLint).json()).structuredContent.diagnostics,
    [],
  );
  assert.match(await buffer.textContent(), /# retain this note/);
  assert.doesNotMatch(await buffer.textContent(), /needs:/);
  await buffer.fill(valid);
  const external = valid.replace("name: CI", "name: Remote update");
  await page.evaluate((source) => window.replaceFixtureFile(source), external);
  await buffer.getByText("Remote update", { exact: false }).waitFor();
  const draft = valid.replace("name: CI", "name: My draft");
  await buffer.fill(draft);
  const concurrent = valid.replace("name: CI", "name: New upstream");
  await page.evaluate(
    (source) => window.replaceFixtureFile(source),
    concurrent,
  );
  const conflict = app.getByRole("region", { name: "External file change" });
  await conflict.getByLabel("Latest file to current buffer").waitFor();
  const changes = await conflict.innerText();
  assert.match(changes, /New upstream/);
  assert.match(changes, /My draft/);
  await conflict.getByRole("button", { name: "Keep my buffer" }).click();
  await app.getByRole("button", { name: "Save file", exact: true }).click();
  await app.getByText("Saved through the host.", { exact: true }).waitFor();
  await app.getByRole("button", { name: "YAML", exact: true }).click();
  assert.match(await buffer.innerText(), /My draft/);
  console.log(
    "Compiled file editor and real MCP actionlint verified on unsaved YAML, including line 6, column 5, navigation, automatic lint, live cache advisories, clean host refresh, and preserving unsaved edits across an external change.",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
