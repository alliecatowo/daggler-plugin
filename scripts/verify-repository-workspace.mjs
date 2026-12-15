import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createDesignServer } from "./preview-design.mjs";
import {
  repositoryWorkflowOrigin,
  repositoryWorkflowSource,
} from "../docs/design/live/workflow-fixture.js";

const server = createDesignServer();
const browser = await chromium.launch();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
  });
  page.setDefaultTimeout(8000);
  const app = page.frameLocator("iframe");

  await page.goto(url + "/live/?scene=scoped");
  await app.getByRole("button", { name: "Explore runs" }).click();
  const selectors = app.getByRole("region", {
    name: "GitHub workspace selectors",
  });
  await selectors.getByRole("button", { name: "Branch: main" }).click();
  await selectors.getByRole("button", { name: /release\/next/ }).waitFor();
  const refs = selectors.getByRole("region", {
    name: "Switch branches or tags",
  });
  await refs.getByRole("button", { name: "Tags", exact: true }).click();
  await refs.getByRole("button", { name: "v1.1.0", exact: true }).click();
  assert.ok(
    await selectors.getByRole("button", { name: "Run: Runs" }).isDisabled(),
  );
  await selectors.getByRole("button", { name: "Branch: v1.1.0" }).click();
  await refs.getByRole("button", { name: "Branches", exact: true }).click();
  await selectors.getByRole("button", { name: /^main/ }).click();
  await selectors.getByRole("button", { name: "Run: Runs" }).click();
  const selectedRun = selectors
    .getByRole("button", { name: /Run #12 · Attempt 2/ })
    .first();
  await selectedRun.click();
  await app.getByRole("region", { name: "Run details" }).waitFor();

  await app.getByRole("button", { name: "Run history" }).click();
  await app.getByRole("button", { name: "Browse workflows" }).click();
  const catalog = app.getByRole("region", { name: "Repository workflows" });
  const open = catalog.getByRole("button", {
    name: "Open YAML for Nightly checks · workflow 78",
  });
  await open.click();
  const create = app.getByRole("button", {
    name: "Create private draft",
    exact: true,
  });
  await create.waitFor();
  assert.match(
    await app.locator(".viewer").innerText(),
    /name: Nightly checks/,
  );
  await selectors
    .getByRole("button", { name: "Workflow: nightly.yml" })
    .waitFor();
  await selectors.getByRole("button", { name: "Run: Runs" }).click();
  await selectors.getByText("No runs matched this scope.").waitFor();

  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith("/fixture/draft-tool") &&
      response.request().postDataJSON().name ===
        "create_repository_workflow_draft",
  );
  await create.click();
  const response = await created;
  assert.deepEqual(
    response.request().postDataJSON().arguments,
    repositoryWorkflowOrigin,
  );
  const result = await response.json();
  assert.deepEqual(
    result.structuredContent.fileOrigin,
    repositoryWorkflowOrigin,
  );
  assert.equal(result.structuredContent.origin, undefined);
  assert.equal(result._meta.source, repositoryWorkflowSource);
  await app
    .getByText(/Draft revision 0/)
    .first()
    .waitFor();
  await selectors
    .getByRole("button", { name: "Workflow: nightly.yml" })
    .waitFor();
  await page.goto(url + "/live/?scene=history");
  await app.getByRole("button", { name: "Explore runs" }).click();
  await selectors
    .getByRole("button", { name: "Branch: Default branch" })
    .click();
  await selectors
    .getByRole("region", { name: "Switch branches or tags" })
    .getByRole("button", { name: /^main/ })
    .click();
  await selectors.getByRole("button", { name: "Run: Runs" }).click();
  await selectors.getByRole("button", { name: /Run #12 · Attempt 2/ }).click();
  await app.getByRole("region", { name: "Run details" }).waitFor();
  await app.getByRole("button", { name: "Run history" }).click();
  await app.getByRole("region", { name: "Workflow runs" }).waitFor();
  await selectors.getByRole("button", { name: "Branch: main" }).waitFor({
    timeout: 3500,
  });

  // A directly opened run has no previous list, so use its verified scope.
  await page.goto(url + "/live/?scene=passed");
  await app.getByRole("button", { name: "Inspect attempt" }).click();
  await app.getByRole("region", { name: "Run details" }).waitFor();
  await app.getByRole("button", { name: "Run history" }).click();
  await app
    .getByRole("region", { name: "Workflow runs" })
    .getByText("Workflow #34 · main", { exact: true })
    .waitFor();

  console.log(
    "Verified remote workflow, branch and run selectors, scoped run history, provider run number, opening a no-runs workflow by commit, and private draft provenance without a run.",
  );
} finally {
  await browser.close();
  server.close();
}
