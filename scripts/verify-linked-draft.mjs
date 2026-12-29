import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runDesignSession } from "./lib/design-harness.mjs";
import { file, runOrigin } from "../docs/design/live/workflow-fixture.js";

await runDesignSession(
  async ({ url, page, pageErrors: errors }) => {
    page.setDefaultTimeout(6000);
    const app = page.frameLocator("iframe");
    const toolResponse = (name) =>
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/fixture/draft-tool") &&
          response.request().postDataJSON().name === name,
      );
    await page.goto(url);
    await page.getByRole("link", { name: "Investigate PR #17" }).click();
    await app
      .locator(".inline-card")
      .getByRole("heading", { name: "CI", exact: true })
      .waitFor();
    await app
      .locator(".inline-card")
      .getByText(/PR #17 · main/)
      .waitFor();
    await app.getByRole("button", { name: "Explore runs" }).click();
    const run = app.getByRole("region", { name: "Workflow runs" });
    await run.getByRole("button", { name: "Inspect" }).first().click();
    const details = app.getByRole("region", { name: "Run details" });
    assert.match(await details.innerText(), /Run 89 · Attempt 2/);
    await details.getByText("Failed: Check types", { exact: true }).waitFor();
    const failedSteps = details
      .locator("li.ci-job")
      .filter({ hasText: "Failed: Check types" })
      .locator("details.step-log-list");
    assert.equal(await failedSteps.getByRole("listitem").count(), 3);
    await failedSteps.locator("summary").click();
    await details.getByText("Failed: Check types", { exact: true }).waitFor();
    assert.equal(await failedSteps.getAttribute("open"), null);
    await failedSteps.locator("summary").click();

    await page.evaluate(() => {
      window.repairPrompt = null;
      window.addEventListener("message", ({ data }) => {
        if (data?.method === "ui/message") window.repairPrompt = data.params;
      });
    });
    const fix = details.getByRole("button", {
      name: "Draft fix in ChatGPT",
      exact: true,
    });
    await fix.click();
    await page.waitForFunction(() => window.repairPrompt !== null);
    const message = await page.evaluate(() => window.repairPrompt);
    assert.equal(message._meta["openai/message"].send, true);
    assert.match(
      message.content[0].text,
      /run 89, attempt 2, commit [a-f0-9]{40}, job \d+, step 3/,
    );
    assert.match(message.content[0].text, /private draft.*revision diff/);
    assert.match(
      message.content[0].text,
      /Do not edit local files, write to GitHub, publish, or run anything/,
    );
    const gitHubLink = details.getByRole("button", { name: "Open on GitHub" });
    assert.equal((await gitHubLink.innerText()).trim(), "");
    await details
      .getByRole("button", { name: "Read log for Checkout", exact: true })
      .click();
    await app
      .getByRole("region", { name: "Redacted log reader" })
      .getByText("Process completed with exit code 0.")
      .waitFor();
    await app.getByText(/Repair target · .*Step 3: Check types/).waitFor();
    await page.evaluate(() => {
      window.repairPrompt = null;
    });
    await app
      .getByRole("button", { name: "Draft fix in ChatGPT", exact: true })
      .click();
    await page.waitForFunction(() => window.repairPrompt !== null);
    const repairFromSuccessfulStep = await page.evaluate(
      () => window.repairPrompt.content[0].text,
    );
    assert.match(
      repairFromSuccessfulStep,
      /run 89, attempt 2, commit [a-f0-9]{40}, job \d+, step 3\./,
    );
    await app.getByRole("button", { name: "Back", exact: true }).click();
    await details
      .getByRole("button", { name: /Read log for Check types/ })
      .click();
    const log = app.getByRole("region", { name: "Redacted log reader" });
    await log.getByText(/TS2322/).waitFor();
    await log.getByRole("button", { name: "Jump to error" }).click();
    assert.match(
      await log.locator(".log-record:focus").innerText(),
      /Type 'string' is not assignable to type 'number'/,
    );
    await app.getByRole("button", { name: "Workflow at this commit" }).click();
    const button = app.getByRole("button", {
      name: "Create private draft",
      exact: true,
    });
    await button.waitFor();
    await app.getByRole("button", { name: "YAML", exact: true }).click();
    await app
      .getByText("run: npm run typecheck", { exact: false })
      .first()
      .waitFor();
    const createResponse = toolResponse("create_run_workflow_draft");
    await button.click();
    await app
      .getByText(/Draft revision 0/)
      .first()
      .waitFor();
    await app.getByRole("button", { name: "Fields", exact: true }).click();
    const panel = app.locator(".atlas-field-panel");
    await app
      .getByRole("combobox", { name: "Target job" })
      .selectOption("test");
    const token = panel.getByRole("textbox", {
      name: "Add Node version",
    });
    await token.fill("26");
    await token.press("Enter");
    assert.match(await panel.locator(".atlas-fragment").innerText(), /26/);
    const editResponse = toolResponse("apply_workflow_edit");
    await panel
      .getByRole("button", { name: /^(Add field|Apply change)$/ })
      .click();
    await app
      .getByText(/Draft revision 1/)
      .first()
      .waitFor();
    await app.getByRole("button", { name: "Lint", exact: true }).click();
    const lint = app.getByRole("region", { name: "Lint results" });
    assert.match(await lint.innerText(), /Lint · Revision 1/);
    assert.match(
      await app
        .locator(".atlas-diagnostic")
        .filter({ hasText: "SEC_WRITE_ALL" })
        .innerText(),
      /warning/i,
    );
    await app.getByRole("button", { name: "Diff", exact: true }).click();
    const diff = app.getByRole("region", { name: "Review draft" });
    assert.match(await diff.innerText(), /Base revision 0 · Draft revision 1/);
    assert.match(await diff.innerText(), /26/);
    const asToolCall = async (response) => ({
      request: response.request().postDataJSON(),
      result: await response.json(),
    });
    const created = await asToolCall(await createResponse);
    const updated = await asToolCall(await editResponse);
    assert.deepEqual(created.request.arguments, runOrigin);
    assert.equal(created.result._meta.source, file.source);
    assert.equal(created.result.structuredContent.revision, 0);
    assert.deepEqual(updated.result.structuredContent.origin, runOrigin);
    assert.equal(updated.result.structuredContent.revision, 1);
    assert.equal(
      updated.request.arguments.draftId,
      created.result.structuredContent.draftId,
    );
    assert.equal(updated.request.arguments.expectedRevision, 0);
    assert.match(updated.result._meta.diff, /^\+.*26/m);
    assert.equal(updated.result.structuredContent.inspection.jobs.length, 3);
    const callFixtureTool = (name, args, otherOwner = false) =>
      page.evaluate(
        async ({ name, args, otherOwner }) => {
          const res = await fetch("/fixture/draft-tool", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-daggler-fixture": otherOwner
                ? crypto.randomUUID()
                : sessionStorage.getItem("daggler-preview-session"),
            },
            body: JSON.stringify({ name, arguments: args }),
          });
          return res.json();
        },
        { name, args, otherOwner },
      );
    const draftId = created.result.structuredContent.draftId;
    const replayed = await callFixtureTool(
      "apply_workflow_edit",
      updated.request.arguments,
    );
    assert.equal(replayed.structuredContent.revision, 1);
    assert.match(replayed.content[0].text, /already processed/i);
    const stale = await callFixtureTool("apply_workflow_edit", {
      ...updated.request.arguments,
      operationId: randomUUID(),
    });
    assert.equal(stale.isError, true);
    assert.equal(stale._meta.code, "REVISION_CONFLICT");
    const otherOwner = await callFixtureTool(
      "get_workflow_draft",
      { draftId },
      true,
    );
    assert.equal(otherOwner.isError, true);
    assert.equal(otherOwner._meta?.source, undefined);
    const reopened = await callFixtureTool("get_workflow_draft", { draftId });
    assert.equal(reopened.structuredContent.revision, 1);
    assert.equal(reopened._meta.diff, updated.result._meta.diff);

    await app.getByRole("button", { name: "Graph", exact: true }).click();
    const edge = app.getByLabel("Dependency from build to test", {
      exact: true,
    });
    await edge.focus();
    await edge
      .getByRole("button", { name: "Insert job between build and test" })
      .press("Enter");
    const job = app.getByRole("complementary", { name: "Job details" });
    const jobId = job.getByRole("textbox", { name: "Job ID" });
    await jobId.fill("gate");
    await job
      .getByRole("textbox", { name: "Command", exact: true })
      .fill("echo gate");
    const preview = job.getByRole("button", { name: "Preview insertion" });
    const insert = job.getByRole("button", { name: "Insert job", exact: true });
    await preview.click();
    await job.getByText("Changes to revision 1", { exact: true }).waitFor();

    const concurrent = await callFixtureTool("apply_workflow_edit", {
      draftId,
      expectedRevision: 1,
      operationId: randomUUID(),
      commands: [
        { type: "job.setRunner", jobId: "build", runsOn: "macos-latest" },
      ],
    });
    assert.equal(concurrent.structuredContent.revision, 2);
    const staleInsert = toolResponse("apply_workflow_edit");
    await insert.click();
    const staleInsertion = await asToolCall(await staleInsert);
    assert.equal(staleInsertion.request.arguments.expectedRevision, 1);
    assert.equal(staleInsertion.result._meta.code, "REVISION_CONFLICT");
    await job
      .getByText("Inserting job…", { exact: true })
      .waitFor({ state: "hidden" });
    await app.getByRole("button", { name: "Refresh revision" }).click();
    await app
      .getByText(/Draft revision 2/)
      .first()
      .waitFor();
    await preview.waitFor();
    assert.equal(await jobId.inputValue(), "gate");
    assert.equal(await job.getByLabel("Dependency insertion diff").count(), 0);
    await preview.click();
    await job.getByText("Changes to revision 2", { exact: true }).waitFor();
    const confirmed = toolResponse("apply_workflow_edit");
    await insert.click();
    const insertion = await asToolCall(await confirmed);
    assert.equal(insertion.request.arguments.expectedRevision, 2);
    assert.equal(insertion.result.structuredContent.revision, 3);
    assert.match(insertion.result._meta.source, /runs-on: macos-latest/);
    assert.match(insertion.result._meta.source, /test:\n[\s\S]*?needs: gate/);
    await app
      .getByLabel("Dependency from gate to test", { exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "Passed PR #17 → exact failed attempt → commit-backed YAML → private matrix and graph edits, revisioned lint and diff, stale insertion recovery, owner isolation, and reread with production MCP tools and a SQLite fixture.",
    );
  },
  { contextOptions: { viewport: { width: 1260, height: 900 } } },
);
