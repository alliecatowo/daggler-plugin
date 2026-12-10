import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { createDesignServer } from "./preview-design.mjs";

const capture = process.argv.includes("--capture");
const directory = "docs/design/components/captures";
const server = createDesignServer();
const browser = await chromium.launch();

async function baseline(base, path) {
  const source = await readFile(path);
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    "8694db8145cdb3f32cabf9b4b0a8a7b18c97f8d591eb146e8abe7c39dec6568d",
    "Use the widget from the e88fec6 installer attached to the review Page.",
  );
  const page = await browser.newPage({
    viewport: { width: 1160, height: 900 },
    deviceScaleFactor: 1.25,
    reducedMotion: "reduce",
  });
  try {
    await page.route("**/widget", (route) =>
      route.fulfill({ body: source, contentType: "text/html" }),
    );
    await page.goto(base + "/live/?scene=file&theme=light");
    const app = page.frameLocator("iframe");
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    await app.getByLabel("Inspect Build job", { exact: true }).press("Enter");
    await app.locator('.job-tile[data-selected="true"]').waitFor();
    await app.locator(".graph-workspace").screenshot({
      path: "docs/design/components/before-canvas.png",
      animations: "disabled",
    });
  } finally {
    await page.close();
  }
}

async function verifyVariant(base, theme, narrow) {
  const layout = narrow ? "narrow" : "wide";
  const width = narrow ? 390 : 1160;
  const context = await browser.newContext({
    viewport: { width, height: narrow ? 844 : 900 },
    colorScheme: theme,
    hasTouch: narrow,
    deviceScaleFactor: 1.25,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const app = page.frameLocator("iframe");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const activate = async (locator) => {
    if (narrow) await locator.tap();
    else await locator.press("Enter");
  };
  async function open(scene) {
    await page.goto(base + "/live/?scene=" + scene + "&theme=" + theme);
  }
  async function shot(name, locator) {
    await locator.waitFor();
    assert.ok(
      await app
        .locator("html")
        .evaluate((root) => root.scrollWidth <= root.clientWidth + 1),
      name + " overflows the widget at " + width,
    );
    if (capture) {
      await locator.screenshot({
        path: directory + "/" + layout + "-" + theme + "-" + name + ".png",
        animations: "disabled",
      });
    }
  }
  try {
    await open("failure");
    const card = app.getByRole("main", { name: "Daggler result" });
    await card.getByRole("button", { name: "Read failed step" }).waitFor();
    assert.equal(await app.locator("html").getAttribute("data-theme"), theme);
    assert.match(await card.innerText(), /Check types/);
    await shot("inline", card);
    await activate(card.getByRole("button", { name: "Read failed step" }));
    const reader = app.getByRole("region", { name: "Redacted log reader" });
    await reader.waitFor();
    assert.match(await reader.innerText(), /TS2322/);
    await activate(
      app.getByRole("button", { name: "Workflow at this commit", exact: true }),
    );
    await activate(app.getByRole("button", { name: "Graph", exact: true }));
    const execution = app.locator(".graph");
    await execution.getByText("Run 89 · Attempt 2", { exact: true }).waitFor();
    await execution
      .getByRole("listitem", { name: "Check types: Failed" })
      .waitFor();
    const rerunJob = execution.getByRole("button", {
      name: "Review rerun of Typecheck",
      exact: true,
    });
    await rerunJob.waitFor();
    assert.equal(
      await rerunJob.getAttribute("title"),
      "Review rerun of Typecheck",
    );
    assert.equal(
      await execution
        .getByRole("button", { name: "Review rerun of Test", exact: true })
        .count(),
      0,
    );
    await shot("execution", execution);
    await activate(
      app.getByRole("button", { name: "Re-run jobs", exact: true }),
    );
    const rerunMenu = app.getByRole("group", {
      name: "Re-run jobs",
      exact: true,
    });
    await activate(
      rerunMenu.getByRole("button", { name: /^Re-run Typecheck/ }),
    );
    const jobApproval = app.getByRole("region", {
      name: "Approve sandbox action",
    });
    await jobApproval
      .getByRole("heading", { name: "Rerun failed GitHub job" })
      .waitFor();
    assert.match(await jobApproval.innerText(), /Typecheck/);
    assert.match(await jobApproval.innerText(), /89 · attempt 2/);
    await open("history");
    await activate(app.getByRole("button", { name: "Explore runs" }));
    const runs = app.getByRole("region", { name: "Workflow runs" });
    const rows = runs.locator(".atlas-run-row");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    assert.match(await rows.first().innerText(), /Run 89 · Attempt 2/);
    assert.equal(
      await rows.first().locator(".atlas-run-status").getAttribute("data-tone"),
      "failure",
    );
    assert.equal(
      await rows.last().locator(".atlas-run-status").getAttribute("data-tone"),
      "success",
    );
    await shot("runs", runs.locator(".atlas-run-list"));
    await activate(rows.first().getByRole("button", { name: "Inspect" }));
    await app
      .getByRole("region", { name: "Run details" })
      .getByText(/Run 89 · Attempt 2/)
      .first()
      .waitFor();

    await open("file");
    await app.getByRole("textbox", { name: "Workflow YAML" }).waitFor();
    const fileEditor = app.getByRole("region", { name: "YAML editor" });
    await fileEditor.locator(".lint-engine-status").waitFor();
    await fileEditor
      .getByText(/Checking with actionlint/)
      .waitFor({ state: "hidden" });
    await shot("file", fileEditor);
    await activate(app.getByRole("button", { name: "Graph", exact: true }));
    const job = app.getByLabel("Inspect Build job", { exact: true });
    await job.waitFor();
    if (narrow) await job.tap();
    else await job.click();
    const node = job.locator(".atlas-job");
    assert.equal(await node.getAttribute("data-selected"), "true");
    assert.doesNotMatch(await node.innerText(), /jobs\.build/);
    if (!narrow) await job.hover();
    const stem = job.getByRole("button", { name: "Add job after Build" });
    await stem.waitFor();
    const fitted = await app.locator(".graph").evaluate(async (graph) => {
      const deadline = performance.now() + 1800;
      while (performance.now() < deadline) {
        const canvas = graph.getBoundingClientRect();
        const nodes = Array.from(graph.querySelectorAll(".atlas-job"));
        if (
          nodes.length === 3 &&
          nodes.every((node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.left >= canvas.left - 1 &&
              rect.right <= canvas.right + 1 &&
              rect.top >= canvas.top - 1 &&
              rect.bottom <= canvas.bottom + 1
            );
          })
        )
          return true;
        await new Promise(requestAnimationFrame);
      }
      return false;
    });
    assert.ok(
      fitted,
      "All three jobs must remain within the measured canvas after the inspector opens at " +
        width +
        "px",
    );
    await shot("node", node);
    await shot("canvas", app.locator(narrow ? ".graph" : ".graph-workspace"));
    await activate(stem);
    await app.getByRole("heading", { name: "Add job after build" }).waitFor();
    await app.locator(".atlas-job[data-pending=true]").waitFor();
    await activate(app.getByRole("button", { name: "Cancel", exact: true }));
    await app.locator(".graph").evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    });
    const edge = app.getByLabel("Dependency from build to test", {
      exact: true,
    });
    await edge.focus();
    await edge.press("Enter");
    await edge
      .getByRole("button", { name: "Insert job between build and test" })
      .waitFor();
    assert.equal(
      await edge
        .locator(".atlas-edge-outlet")
        .evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
    await shot("stem", app.locator(".graph"));
    await activate(app.getByRole("button", { name: "Fields", exact: true }));
    const panel = app.locator(".atlas-field-panel");
    await panel.waitFor();
    await app
      .getByRole("combobox", { name: "Target job" })
      .selectOption("test");
    assert.match(
      await panel.locator(".atlas-field-path").innerText(),
      /jobs\.test\.strategy\.matrix\.node/,
    );
    const token = panel.getByRole("textbox", {
      name: "New value for Axis values",
    });
    await token.fill("26");
    await token.press("Enter");
    const fragment = panel.locator(".atlas-fragment");
    assert.match(await fragment.innerText(), /26/);
    await shot("field", panel);
    await shot("fragment", fragment);
    const edit = panel.getByRole("button", {
      name: /^(Add field|Apply change)$/,
    });
    await activate(edit);
    await panel.getByText("Applied to the workflow.").waitFor();
    await activate(panel.getByRole("button", { name: "Open YAML" }));
    const source = app.getByRole("textbox", { name: "Workflow YAML" });
    assert.match(await source.innerText(), /26/);
    await activate(app.getByRole("button", { name: "Lint", exact: true }));
    const diagnostic = app
      .locator(".atlas-diagnostic")
      .filter({ hasText: "SEC_WRITE_ALL" });
    await diagnostic.waitFor();
    assert.equal(await diagnostic.getAttribute("data-severity"), "warning");
    const sourceLink = diagnostic.getByRole("button", { name: /YAML line/ });
    const line = Number((await sourceLink.innerText()).match(/line (\d+)/)[1]);
    await shot("diagnostic", diagnostic);
    await activate(sourceLink);
    await source.waitFor();
    assert.match(
      await source
        .locator(".cm-line")
        .nth(line - 1)
        .innerText(),
      /permissions: write-all/,
    );
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  if (capture) await mkdir(directory, { recursive: true });
  const option = process.argv.indexOf("--baseline-widget");
  if (option >= 0) {
    assert.ok(capture && process.argv[option + 1]);
    await baseline(base, process.argv[option + 1]);
  }
  for (const theme of ["light", "dark"])
    for (const narrow of [false, true]) {
      await verifyVariant(base, theme, narrow);
      console.log(
        "Passed " +
          theme +
          " at " +
          (narrow ? "390px with touch" : "1160px with keyboard and pointer"),
      );
    }
  await verifyGallery(base);
  await verifyPinRepair(base);
} finally {
  await browser.close();
  server.close();
}

async function verifyGallery(base) {
  const page = await browser.newPage({
    viewport: { width: 1260, height: 900 },
    deviceScaleFactor: 1.25,
  });
  try {
    await page.goto(base + "/components/");
    await page.getByRole("heading", { name: "Field panel" }).waitFor();
    await page.getByRole("button", { name: "Try in widget" }).click();
    const inner = page.frameLocator("#live").frameLocator("iframe");
    await inner.locator(".atlas-field-panel").waitFor();
    await page.getByRole("button", { name: "Job node", exact: true }).click();
    await inner
      .locator('.atlas-job[data-selected="true"]')
      .getByText("Build", { exact: true })
      .first()
      .waitFor();
    await page.getByRole("button", { name: "Run outcome canvas" }).click();
    await inner
      .getByRole("listitem", { name: "Check types: Failed" })
      .waitFor();
    await page.getByRole("button", { name: "Run and attempt row" }).click();
    await inner.locator(".atlas-run-row").first().waitFor();
    await page.getByRole("button", { name: "View capture" }).click();
    await page.getByRole("button", { name: "Dark" }).click();
    await page.getByRole("button", { name: "Touch" }).click();
    assert.match(
      await page.locator("#capture").getAttribute("src"),
      /narrow-dark-runs.png$/,
    );
    await page.goto(base + "/components/?sheet=1");
    await page.locator(".print-sheet img").first().waitFor();
    assert.equal(await page.locator(".print-sheet img").count(), 6);
    await page
      .locator(".print-sheet img")
      .evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode())));
    if (capture)
      await page.locator(".print-sheet").screenshot({
        path: "docs/design/components/production-sheet.png",
        animations: "disabled",
      });
    console.log(
      "Passed component gallery navigation, real nested widgets and six-component sheet.",
    );
  } finally {
    await page.close();
  }
}

async function verifyPinRepair(base) {
  const page = await browser.newPage({
    viewport: { width: 1160, height: 900 },
  });
  page.setDefaultTimeout(5000);
  try {
    await page.goto(base + "/live/?scene=file");
    const app = page.frameLocator("iframe");
    const editor = app.getByRole("textbox", { name: "Workflow YAML" });
    const ref = "actions/checkout@v4.2.2";
    const pinned = "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683";
    const source = [
      "name: Pin fixture",
      "on: push",
      "permissions: {}",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      `      - uses: '${ref}' # keep tag note`,
    ].join("\n");
    await editor.fill(source);
    await app
      .getByRole("button", {
        name: "Fix SEC_MUTABLE_REF: pin " + ref + " to the reviewed commit",
      })
      .click();
    await editor
      .getByText(`uses: '${pinned}' # keep tag note`, { exact: false })
      .waitFor();
    await editor.press("ControlOrMeta+z");
    await editor
      .getByText(`uses: '${ref}' # keep tag note`, { exact: false })
      .waitFor();
    await app.getByRole("button", { name: "Lint", exact: true }).click();
    const finding = app
      .locator(".atlas-diagnostic")
      .filter({ hasText: "SEC_MUTABLE_REF" });
    await finding
      .getByRole("button", { name: "Preview fix", exact: true })
      .click();
    assert.match(
      await finding.getByLabel("Proposed YAML change").innerText(),
      new RegExp(pinned),
    );
    await finding.getByRole("button", { name: "Apply to draft" }).click();
    await app.getByRole("button", { name: "YAML", exact: true }).click();
    await editor
      .getByText(`uses: '${pinned}' # keep tag note`, { exact: false })
      .waitFor();
    console.log(
      "Verified exact action pin, source Undo, review diff, and draft apply.",
    );
  } finally {
    await page.close();
  }
}
