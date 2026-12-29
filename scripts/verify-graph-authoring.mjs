import assert from "node:assert/strict";
import { runDesignSession } from "./lib/design-harness.mjs";
import {
  matchingGraphExecution,
  projectJobEvidence,
} from "../apps/chatgpt-ui/src/workflow-graph-evidence.ts";
import { file, runOrigin } from "../docs/design/live/workflow-fixture.js";
import { inspectWorkflow } from "../packages/workflow/src/index.ts";

const exact = {
  repository: { owner: runOrigin.owner, name: runOrigin.repo },
  run: {
    id: runOrigin.runId,
    attempt: runOrigin.attempt,
    headSha: runOrigin.headSha,
    status: "completed",
  },
  sandboxControls: { rerun: true },
  jobs: [
    {
      id: 302,
      name: "Test",
      status: "completed",
      conclusion: "success",
      steps: [],
    },
  ],
  jobsTruncated: false,
};
assert.equal(matchingGraphExecution(runOrigin, exact), exact);
assert.equal(
  matchingGraphExecution(runOrigin, {
    ...exact,
    run: { ...exact.run, attempt: exact.run.attempt + 1 },
  }),
  undefined,
);
assert.equal(
  matchingGraphExecution(runOrigin, {
    ...exact,
    run: { ...exact.run, headSha: "2".repeat(40) },
  }),
  undefined,
);
const inspection = inspectWorkflow(file.source);
const pickTest = (execution, hasRunOrigin) =>
  projectJobEvidence(file.source, inspection, execution, hasRunOrigin).get(
    "test",
  );
assert.equal(pickTest(exact).label, "Passed");
assert.equal(pickTest(exact).rerunJobId, undefined);
const failure = {
  ...exact,
  jobs: [{ ...exact.jobs[0], conclusion: "failure" }],
};
assert.equal(pickTest(failure).rerunJobId, 302);
assert.equal(
  pickTest({ ...failure, jobsTruncated: true }).rerunJobId,
  undefined,
);
assert.equal(
  pickTest({ ...failure, sandboxControls: { rerun: false } }).rerunJobId,
  undefined,
);
assert.equal(
  pickTest({ ...failure, jobs: [...failure.jobs, ...failure.jobs] }).rerunJobId,
  undefined,
);
assert.equal(pickTest({ ...exact, jobsTruncated: true }).label, "Unmapped");
assert.equal(
  pickTest({ ...exact, jobs: [...exact.jobs, ...exact.jobs] }).label,
  "Unmapped",
);
assert.equal(
  pickTest({ ...exact, jobs: [{ ...exact.jobs[0], name: "Test (24)" }] }).label,
  "Unmapped",
);
assert.equal(pickTest(undefined, true).label, "No result");

const edge = (app, from, to) =>
  app.getByLabel("Dependency from " + from + " to " + to, { exact: true });
const opacity = (locator) =>
  locator.evaluate((element) => getComputedStyle(element).opacity);
const zoomFactor = (graph) =>
  graph
    .locator(".react-flow__viewport")
    .evaluate(
      (viewport) =>
        new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a,
    );

async function assertPortCentered(job) {
  const source = job.locator(".react-flow__handle.source");
  const distance = await source.evaluate((port) => {
    const button = port.querySelector("button").getBoundingClientRect();
    const dot = port.getBoundingClientRect();
    return Math.hypot(
      button.x + button.width / 2 - dot.x - dot.width / 2,
      button.y + button.height / 2 - dot.y - dot.height / 2,
    );
  });
  assert.ok(
    distance < 1,
    "The add button must replace the source dot in place",
  );
}

async function centeredGraph(graph) {
  const centered = await graph.evaluate(async (el) => {
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      const canvas = el.getBoundingClientRect();
      const cards = [...el.querySelectorAll(".atlas-job")].map((node) =>
        node.getBoundingClientRect(),
      );
      if (cards.length === 3 && cards.every(({ width }) => width > 100)) {
        const x =
          Math.min(...cards.map(({ left }) => left)) +
          Math.max(...cards.map(({ right }) => right));
        const y =
          Math.min(...cards.map(({ top }) => top)) +
          Math.max(...cards.map(({ bottom }) => bottom));
        if (
          Math.abs(x - canvas.left - canvas.right) < 10 &&
          Math.abs(y - canvas.top - canvas.bottom) < 10
        )
          return true;
      }
      await new Promise(requestAnimationFrame);
    }
    return false;
  });
  assert.ok(centered, "The visible canvas must center all three jobs");
}
await runDesignSession(
  async ({ browser, url, page }) => {
    page.setDefaultTimeout(5000);
    await page.goto(url + "/live/?scene=file");
    const app = page.frameLocator("iframe");
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    const initialGraph = app.locator(".graph");
    await centeredGraph(initialGraph);
    const initialZoom = await zoomFactor(initialGraph);
    await app.getByRole("button", { name: "Zoom in", exact: true }).click();
    const increasedZoom = await zoomFactor(initialGraph);
    assert.ok(increasedZoom > initialZoom);
    await app.getByRole("button", { name: "YAML", exact: true }).click();
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    assert.equal(
      await zoomFactor(initialGraph),
      increasedZoom,
      "Showing the same canvas should retain the user's zoom",
    );
    await app.getByRole("button", { name: "Fit graph", exact: true }).click();
    const build = app.getByLabel("Inspect Build job", { exact: true });
    const outlet = build.locator(".atlas-outlet");
    await build.hover();
    assert.equal(await opacity(outlet), "1");
    await assertPortCentered(build);
    await build.getByRole("button", { name: "Add job after Build" }).click();
    await app.getByRole("heading", { name: "Add job after build" }).waitFor();
    await app.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await app.locator(".atlas-job").count(), 3);

    const addFromPort = build.getByRole("button", {
      name: "Add job after Build",
    });
    await page.mouse.move(0, 0);
    await addFromPort.focus();
    assert.equal(await opacity(outlet), "1");
    await addFromPort.press("Enter");
    await app.getByRole("heading", { name: "Add job after build" }).waitFor();
    await app.getByRole("button", { name: "Cancel" }).click();

    const original = edge(app, "build", "test");
    await app
      .getByRole("button", { name: "Add job", exact: true })
      .evaluate(async () => {
        await new Promise(requestAnimationFrame);
      });
    await original.focus();
    assert.equal(await opacity(original.locator(".atlas-edge-outlet")), "1");
    await original
      .getByRole("button", { name: "Insert job between build and test" })
      .press("Enter");
    await app.getByRole("textbox", { name: "Job ID" }).fill("gate");
    const command = app.getByRole("textbox", { name: "Command", exact: true });
    await command.fill("echo gate");
    const preview = app.getByRole("button", { name: "Preview insertion" });
    const planned = app.getByLabel("Dependency insertion diff");
    await preview.click();
    assert.match(
      await planned.textContent(),
      /^-    needs: build\n\+    needs: gate$/m,
    );
    assert.match(
      await planned.textContent(),
      /^\+  gate:[\s\S]*^\+      - build$/m,
    );
    assert.equal(await original.count(), 1);
    await command.fill("echo gate reviewed");
    assert.equal(await planned.count(), 0);
    await preview.click();
    assert.match(await planned.textContent(), /echo gate reviewed/);
    await app.getByRole("button", { name: "Insert job", exact: true }).click();
    await edge(app, "build", "gate").waitFor();
    await edge(app, "gate", "test").waitFor();
    assert.equal(await original.count(), 0);
    assert.equal(await edge(app, "build", "typecheck").count(), 1);
    assert.equal(await app.locator(".atlas-job").count(), 4);
    await app.getByRole("button", { name: "YAML", exact: true }).click();
    const yaml = await app
      .getByRole("textbox", { name: "Workflow YAML" })
      .locator(".cm-line")
      .allTextContents();
    assert.match(yaml.join("\n"), /\brun: echo gate reviewed\b/);

    // Start a fresh fixture so each native gesture can be checked against its YAML graph.
    await page.goto(url + "/live/?scene=file");
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    const pane = app.locator(".react-flow__pane");
    const node = (id) => app.getByTestId("rf__node-" + id);
    const center = async (locator) => {
      const rect = await locator.boundingBox();
      assert.ok(rect);
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    };
    async function drag(source, to) {
      const from = await center(source);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 16 });
      await page.mouse.up();
    }
    async function settled() {
      // React Flow measures nodes and applies fit on the next frame after the inspector resizes.
      await pane.evaluate(async () => {
        for (let i = 0; i < 4; i++)
          await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    }
    const layout = (id) =>
      node(id).evaluate((el) => {
        const { e: x, f: y } = new DOMMatrixReadOnly(
          getComputedStyle(el).transform,
        );
        return { x, y };
      });
    await node("test").hover();
    const before = await layout("test");
    const tile = node("test").locator(".atlas-node-heading");
    const from = await center(tile);
    await drag(tile, { x: from.x - 35, y: from.y + 20 });
    const after = await layout("test");
    assert.ok(
      Math.abs(after.x - before.x) > 10,
      "Dragging the tile should move its layout",
    );
    assert.equal(await app.locator(".atlas-job").count(), 3);
    assert.equal(await app.locator(".react-flow__edge").count(), 2);

    const closeInspector = app.getByRole("button", {
      name: "Close job details",
    });
    if (await closeInspector.isVisible()) await closeInspector.click();
    await settled();
    await drag(
      node("typecheck").locator(".react-flow__handle.source"),
      await center(node("test").locator(".react-flow__handle.target")),
    );
    await edge(app, "typecheck", "test").waitFor();
    assert.equal(await app.getByRole("textbox", { name: "Job ID" }).count(), 0);

    const graph = app.locator(".graph");
    async function spot(xFraction, yFraction) {
      await settled();
      const bounds = await pane.boundingBox();
      assert.ok(bounds);
      const local = await pane.evaluate(
        (el, [xFraction, yFraction]) => {
          const r = el.getBoundingClientRect();
          for (const [x, y] of [
            [xFraction, yFraction],
            [0.7, 0.25],
            [0.7, 0.8],
            [0.2, 0.7],
            [0.2, 0.35],
            [0.4, 0.2],
            [0.4, 0.8],
          ]) {
            if (
              document.elementFromPoint(
                r.x + r.width * x,
                r.y + r.height * y,
              ) === el
            )
              return { x: r.width * x, y: r.height * y };
          }
          throw new Error("No empty drop target on the canvas");
        },
        [xFraction, yFraction],
      );
      const point = { x: bounds.x + local.x, y: bounds.y + local.y };
      const world = await graph
        .locator(".react-flow__viewport")
        .evaluate((el, local) => {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
          return {
            x: (local.x - matrix.e) / matrix.a,
            y: (local.y - matrix.f) / matrix.d,
          };
        }, local);
      return { point, world, local };
    }
    const dependentDrop = await spot(0.84, 0.76);
    await drag(
      node("build").locator(".react-flow__handle.source"),
      dependentDrop.point,
    );
    await app.getByRole("heading", { name: "Add job after build" }).waitFor();
    const submitJob = async (id) => {
      const form = app
        .locator("form")
        .filter({ has: app.getByRole("textbox", { name: "Job ID" }) });
      await form.getByRole("textbox", { name: "Job ID" }).fill(id);
      await form
        .getByRole("textbox", { name: "Command", exact: true })
        .fill("echo ready");
      await form.getByRole("button", { name: "Add job", exact: true }).click();
      await node(id).waitFor();
    };
    await submitJob("placed");
    await edge(app, "build", "placed").waitFor();
    const placed = await layout("placed");
    assert.ok(
      Math.abs(placed.x - dependentDrop.world.x) < 4 &&
        Math.abs(placed.y - (dependentDrop.world.y - 45)) < 4,
      "Dependent job input should land at the drop",
    );

    const independentDrop = await spot(0.15, 0.17);
    await app
      .getByRole("button", { name: "Add job", exact: true })
      .dragTo(pane, { targetPosition: independentDrop.local });
    await app.getByRole("heading", { name: "Add job", exact: true }).waitFor();
    await submitJob("independent");
    assert.equal(
      await app
        .locator('.react-flow__edge[aria-label$=" to independent"]')
        .count(),
      0,
    );
    const independent = await layout("independent");
    assert.ok(
      Math.abs(independent.x - (independentDrop.world.x - 93)) < 4 &&
        Math.abs(independent.y - (independentDrop.world.y - 45)) < 4,
      "Independent job should be centered at the drop",
    );
    await page.goto(url + "/live/?scene=file");
    await app
      .getByRole("textbox", { name: "Workflow YAML" })
      .fill(
        file.source.replace(
          "        uses: actions/checkout@v7",
          "        uses: actions/checkout@v7\n        with:\n          fetch-depth: 0\n          path: fixture-action-input-value",
        ),
      );
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    await app.getByLabel("Inspect Typecheck job", { exact: true }).click();
    const rows = app.locator(".inspector-step");
    const rowNames = () =>
      rows.locator(".inspector-step-label").allTextContents();
    assert.deepEqual(await rowNames(), ["Checkout", "Install", "Check types"]);
    const checkout = rows.first();
    const actionReference = checkout.getByText("actions/checkout@v7", {
      exact: true,
    });
    await actionReference.waitFor();
    assert.ok(
      await actionReference.evaluate((reference) => {
        const text = document.createRange();
        text.selectNodeContents(reference);
        return text.getClientRects().length <= 3;
      }),
      "The action reference should stay readable beside step controls in the narrow inspector",
    );
    await checkout.getByText("2 configured inputs", { exact: true }).waitFor();
    assert.doesNotMatch(
      await checkout.textContent(),
      /fixture-action-input-value/,
    );
    assert.equal(await checkout.getByRole("link").count(), 0);
    const handle = rows.nth(2).locator(".step-drag-handle");
    const target = rows.first();
    await handle.dragTo(target, { targetPosition: { x: 15, y: 3 } });
    await target.getByText("Check types", { exact: true }).waitFor();
    assert.deepEqual(await rowNames(), ["Check types", "Checkout", "Install"]);
    const down = app.getByRole("button", {
      name: "Move step 1 down: Check types",
    });
    await down.press("Enter");
    const moved = app.getByRole("button", {
      name: "Move step 2 down: Check types",
    });
    await moved.waitFor();
    assert.equal(
      await moved.evaluate((el) => el === el.ownerDocument.activeElement),
      true,
    );
    await app
      .getByRole("button", { name: "Remove step 2: Check types" })
      .click();
    await rows.nth(1).getByText("Install", { exact: true }).waitFor();
    await app.getByRole("button", { name: "Remove step 1: Checkout" }).click();
    await rows.first().getByText("Install", { exact: true }).waitFor();
    assert.deepEqual(await rowNames(), ["Install"]);
    assert.equal(
      await app.getByRole("button", { name: /Remove step/ }).count(),
      0,
    );
    await app.getByRole("button", { name: "YAML", exact: true }).click();
    const stepSource = await app
      .getByRole("textbox", { name: "Workflow YAML" })
      .innerText();
    assert.match(stepSource, /run: npm ci/);
    assert.doesNotMatch(stepSource, /npm run typecheck|actions\/checkout@v7/);
    assert.match(stepSource, /run: echo "Test"/);

    await page.goto(url + "/live/?scene=failure");
    await app.getByRole("button", { name: "Read failed step" }).click();
    await app.getByRole("button", { name: "Workflow at this commit" }).click();
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    await edge(app, "build", "test").waitFor();
    assert.equal(await app.locator(".atlas-stem-action").count(), 0);
    assert.equal(
      await app.getByRole("button", { name: "Add job", exact: true }).count(),
      0,
    );

    const historicalGraph = app.locator(".graph");
    await historicalGraph
      .getByText("Run 89 · Attempt 2", { exact: true })
      .waitFor();
    const hasEvidence = (id) =>
      app.getByTestId("rf__node-" + id).locator(".atlas-job-status");
    await hasEvidence("typecheck").waitFor();
    assert.equal(
      await hasEvidence("typecheck").getAttribute("aria-label"),
      "Failed",
    );
    assert.match(
      await hasEvidence("typecheck").getAttribute("title"),
      /^Failed · /,
    );
    assert.equal(await hasEvidence("typecheck").innerText(), "");
    assert.equal(
      await hasEvidence("typecheck").evaluate(
        (el) => getComputedStyle(el).backgroundColor,
      ),
      "rgba(0, 0, 0, 0)",
    );
    assert.equal(
      await hasEvidence("typecheck").getAttribute("data-source"),
      "run",
    );
    assert.equal(
      await hasEvidence("build").getAttribute("aria-label"),
      "Passed",
    );
    const passedStep = historicalGraph.getByRole("img", {
      name: "Build: Passed",
      exact: true,
    });
    await passedStep.waitFor();
    assert.equal(await passedStep.getAttribute("data-outcome"), "success");
    const failedStep = historicalGraph.getByRole("img", {
      name: "Check types: Failed",
      exact: true,
    });
    await failedStep.waitFor();
    assert.equal(await failedStep.getAttribute("data-outcome"), "failure");
    assert.ok(
      await failedStep.evaluate((icon) => {
        const label = icon.previousElementSibling;
        return (
          label.textContent === "Check types" &&
          icon.getBoundingClientRect().left >=
            label.getBoundingClientRect().right
        );
      }),
    );
    await app.getByLabel("Inspect Typecheck job", { exact: true }).click();
    await rows
      .first()
      .getByText("actions/checkout@v7", { exact: true })
      .waitFor();
    assert.equal(
      await rows.first().getByRole("button", { name: /Edit/ }).count(),
      0,
    );
    await closeInspector.click();
    await historicalGraph
      .getByRole("button", { name: "Review rerun", exact: true })
      .click();
    const review = app.getByRole("region", {
      name: "Review GitHub Actions rerun",
    });
    await review
      .getByRole("heading", { name: "Rerun GitHub Actions workflow" })
      .waitFor();
    assert.match(await review.innerText(), /89 · attempt 2/);

    await page.goto(url + "/live/?scene=file");
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    await hasEvidence("build").waitFor();
    assert.equal(
      await hasEvidence("build").getAttribute("aria-label"),
      "No run",
    );
    assert.equal(
      await hasEvidence("typecheck").getAttribute("aria-label"),
      "Lint warning",
    );
    assert.equal(
      await hasEvidence("typecheck").getAttribute("data-source"),
      "lint",
    );
    assert.equal(
      await app.locator(".atlas-step-outcome, .atlas-step-progress").count(),
      0,
    );

    const touchPage = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    touchPage.setDefaultTimeout(5000);
    await touchPage.goto(url + "/live/?scene=file");
    const touch = touchPage.frameLocator("iframe");
    await touch.getByRole("button", { name: "Graph", exact: true }).tap();
    const touchBuild = touch.getByLabel("Inspect Build job", { exact: true });
    assert.equal(await opacity(touchBuild.locator(".atlas-outlet")), "0");
    await touchBuild.tap();
    const addAfter = touch.getByRole("button", { name: "Add job after Build" });
    await addAfter.waitFor();
    assert.equal(
      await opacity(
        touch
          .getByLabel("Inspect Build job", { exact: true })
          .locator(".atlas-outlet"),
      ),
      "1",
    );
    await assertPortCentered(touchBuild);
    await addAfter.tap({ trial: true });
    const legibility = await touch
      .getByLabel("Inspect Build job", { exact: true })
      .locator(".atlas-node-heading strong")
      .evaluate((title) => {
        const zoom = new DOMMatrixReadOnly(
          getComputedStyle(title.closest(".react-flow__viewport")).transform,
        ).a;
        return parseFloat(getComputedStyle(title).fontSize) * zoom;
      });
    assert.ok(legibility >= 15, "Job names should remain readable at 390px");
    await addAfter.tap();
    await touch.getByRole("heading", { name: "Add job after build" }).waitFor();
    await touch.getByRole("button", { name: "Cancel" }).tap();
    const touchEdge = edge(touch, "build", "test");
    const hitArea = touchEdge.locator(".react-flow__edge-interaction");
    const midpoint = await hitArea.evaluate((path) => {
      const point = path
        .getPointAtLength(path.getTotalLength() / 2)
        .matrixTransform(path.getScreenCTM());
      const bounds = path.getBoundingClientRect();
      return { x: point.x - bounds.x, y: point.y - bounds.y };
    });
    await hitArea.tap({ position: midpoint });
    const insertForm = touch.getByRole("heading", {
      name: "Insert job between build and test",
    });
    if (!(await insertForm.isVisible())) {
      await touchEdge
        .getByRole("button", { name: "Insert job between build and test" })
        .tap();
    }
    await insertForm.waitFor();
    await touchPage.goto(url + "/live/?scene=file");
    await touchPage.setViewportSize({ width: 320, height: 844 });
    await touch.getByRole("button", { name: "Graph", exact: true }).tap();
    await centeredGraph(touch.locator(".graph"));
    const tinyTest = touch.getByLabel("Inspect Test job", { exact: true });
    await tinyTest.tap();
    await centeredGraph(touch.locator(".graph"));
    const title = tinyTest.locator(".atlas-node-heading strong");
    assert.equal(await title.innerText(), "Test");
    const fontSize = await title.evaluate((el) =>
      parseFloat(getComputedStyle(el).fontSize),
    );
    assert.ok(
      fontSize * (await zoomFactor(touch.locator(".graph"))) >= 15,
      "Test must remain readable at 320px with the inspector open",
    );

    // Distinct hunks must retain source positions, literal YAML text and colors.
    for (const [width, theme] of [
      [320, "dark"],
      [960, "light"],
    ]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url + "/live/?scene=file&theme=" + theme);
      const replacement = 'echo "=== @@ <sample> ' + "a".repeat(100) + '"';
      await app
        .getByRole("textbox", { name: "Workflow YAML" })
        .fill(
          file.source
            .replace("name: CI", "name: Revised # keep")
            .replace('echo "Test"', replacement),
        );
      await app.getByRole("button", { name: "Diff", exact: true }).click();
      const changes = app.getByLabel("Unified workflow diff");
      await changes.waitFor();
      const summary = app.locator(".diff-summary");
      assert.equal(await summary.locator("strong").innerText(), "ci.yml");
      assert.deepEqual(await summary.locator("span").allTextContents(), [
        "+2",
        "−2",
      ]);
      assert.equal(await changes.locator(".diff-hunk").count(), 2);
      const text = await changes.innerText();
      assert.doesNotMatch(text, /^(?:===|--- a\/|\+\+\+ b\/|@@ )/m);
      assert.ok(text.includes(replacement));
      const added = changes.locator('[data-change="added"]');
      assert.equal(
        await added.first().locator(".tok-propertyName").innerText(),
        "name",
      );
      assert.equal(
        await added.first().locator(".tok-comment").innerText(),
        "# keep",
      );
      assert.equal(
        await added.last().locator(".diff-numbers").getAttribute("data-after"),
        "28",
      );
      assert.equal(
        await added.last().locator(".diff-numbers").getAttribute("data-before"),
        null,
      );
      assert.ok(
        await changes.evaluate(
          (node) =>
            node.clientWidth > 180 && node.scrollWidth <= node.clientWidth + 1,
        ),
      );
      assert.ok(
        await added
          .first()
          .evaluate(
            (row) =>
              getComputedStyle(row.querySelector(".tok-propertyName")).color !==
              getComputedStyle(row.querySelector(".tok-string")).color,
          ),
      );
    }

    const releaseJobs = {
      plan: [],
      lint: ["plan"],
      unit: ["plan"],
      package: ["lint", "unit"],
      browser: ["package"],
      sbom: ["package"],
      review: ["browser", "sbom"],
      stage: ["review"],
      report: ["stage"],
    };
    await page.setViewportSize({ width: 420, height: 844 });
    await page.goto(url + "/live/?scene=file");
    await app
      .getByRole("textbox", { name: "Workflow YAML" })
      .fill(
        [
          "name: Release",
          "on: push",
          "jobs:",
          ...Object.entries(releaseJobs).flatMap(([id, needs]) => [
            `  ${id}:`,
            `    name: Release ${id}`,
            "    runs-on: ubuntu-latest",
            ...(needs.length ? [`    needs: [${needs.join(", ")}]`] : []),
            "    steps:",
            `      - name: Check ${id}`,
            "        run: echo ready",
          ]),
          "",
        ].join("\n"),
      );
    await app.getByRole("button", { name: "Graph", exact: true }).click();
    await app.getByRole("button", { name: "Fit graph", exact: true }).click();
    const picker = app.getByRole("combobox", { name: "Inspect a graph job" });
    await picker.focus();
    assert.ok(
      await picker.evaluate((control) => control === document.activeElement),
    );
    assert.equal(await picker.locator("option").count(), 10);
    const inspector = app.getByRole("complementary", { name: "Job details" });
    for (const [id, needs] of Object.entries(releaseJobs)) {
      await picker.selectOption(id);
      await inspector
        .getByRole("heading", { name: `Release ${id}`, exact: true })
        .waitFor();
      await inspector.getByText(`Check ${id}`, { exact: true }).waitFor();
      assert.equal(
        await inspector.locator("dt:text-is('Needs') + dd").innerText(),
        needs.join(", ") || "None",
      );
    }
    assert.equal(await app.locator(".react-flow__node").count(), 9);
    await closeInspector.click();
    await picker.and(app.locator(":focus")).waitFor();
    console.log(
      "Verified centered and retained viewport, readable narrow labels, tile dragging, connecting existing jobs, dependent and independent drop placement, keyboard and touch insertion, step drag/keyboard/removal, YAML, in-place add handles, highlighted narrow and wide diffs and immutable commit graphs.",
    );
  },
  { contextOptions: { viewport: { width: 1160, height: 900 } } },
);
