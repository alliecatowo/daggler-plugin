import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createDesignServer } from "./preview-design.mjs";
const capture = process.argv.includes("--capture");
const server = createDesignServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1160, height: 900 },
    deviceScaleFactor: 1.25,
  });
  page.setDefaultTimeout(5000);
  const url = "http://127.0.0.1:" + server.address().port + "/live/";
  const app = page.frameLocator("iframe");
  const shot = async (name, locator) => {
    await locator.waitFor();
    if (!capture) return;
    await page.waitForTimeout(180);
    await locator.screenshot({ path: "docs/design/live/" + name + ".png" });
  };
  await page.goto(url + "?scene=failure");
  await shot("failed", app.locator(".inline-card:has(h1)"));
  await app.getByRole("button", { name: "Read failed step" }).click();
  await shot(
    "log-reader",
    app.getByRole("region", { name: "Redacted log reader" }),
  );
  const find = app.getByRole("searchbox", { name: "Find in redacted log" });
  await find.fill("assignable");
  assert.equal(await app.locator(".log-record").count(), 1);
  await app.getByRole("button", { name: "Jump to error" }).click();
  assert.equal(await find.inputValue(), "");
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await app.getByRole("button", { name: "Attempt 1", exact: true }).click();
  assert.equal(
    await app.getByRole("button", { name: "Review rerun" }).count(),
    0,
  );
  await app.getByRole("button", { name: "Back", exact: true }).click();
  await app.getByRole("button", { name: "Review rerun" }).click();
  await shot(
    "rerun",
    app.getByRole("region", { name: "Approve sandbox action" }),
  );
  await app.getByRole("button", { name: "Confirm rerun" }).click();
  await app.getByText(/Fixture receipt/).waitFor();
  await page.goto(url + "?scene=history");
  await shot("history", app.locator(".inline-card:has(h1)"));
  await app.getByRole("button", { name: /#89/ }).click();
  await app.getByRole("button", { name: "Run workflow…" }).click();
  await app.getByLabel("suite").selectOption("1");
  await app.getByRole("button", { name: "Review dispatch" }).click();
  await app.getByText("full", { exact: true }).waitFor();
  await page.goto(url + "?scene=passed");
  await shot("passed", app.locator(".inline-card:has(h1)"));
  await page.goto(url + "?scene=checks");
  await shot("checks", app.locator(".inline-card:has(h1)"));
  await page.goto(url + "?scene=file");
  await app.getByRole("textbox", { name: "Workflow YAML" }).waitFor();
  await app.getByRole("button", { name: "Graph", exact: true }).click();
  await page.waitForFunction(
    () => {
      const canvas = document
        .querySelector("iframe")
        ?.contentDocument?.querySelector(".react-flow");
      if (!canvas) return false;
      const cards = Array.from(
        canvas.querySelectorAll(".react-flow__node"),
        (node) => node.getBoundingClientRect(),
      );
      if (cards.length !== 3 || cards.some(({ width }) => width <= 100))
        return false;
      const { left, right, top, bottom } = canvas.getBoundingClientRect();
      const firstX = Math.min(...cards.map((card) => card.left));
      const lastX = Math.max(...cards.map((card) => card.right));
      const firstY = Math.min(...cards.map((card) => card.top));
      const lastY = Math.max(...cards.map((card) => card.bottom));
      return (
        Math.abs(firstX + lastX - (left + right)) < 10 &&
        Math.abs(firstY + lastY - (top + bottom)) < 10
      );
    },
    null,
    { timeout: 5000 },
  );
  await shot("canvas", app.locator(".viewer"));
  await app.getByRole("button", { name: /^Lint$/ }).click();
  await app.getByText("SEC_WRITE_ALL").waitFor();
  await shot("lint", app.locator(".viewer"));
  await app.getByRole("button", { name: "Graph", exact: true }).click();
  const build = app.getByRole("group", { name: "Inspect Build job" });
  const addAfterBuild = build.getByRole("button", {
    name: "Add job after Build",
  });
  const stem = build.locator(".job-stem");
  const inspector = app.getByRole("complementary", { name: "Job details" });
  await build.hover();
  await addAfterBuild.hover();
  assert.equal(
    await stem.evaluate((element) => getComputedStyle(element).opacity),
    "1",
  );
  await addAfterBuild.press("Enter");
  await inspector.getByLabel("Job ID").press("Escape");
  await build.locator(".job-stem-add:focus").waitFor();
  await addAfterBuild.press("Enter");
  await inspector.getByLabel("Job ID").fill("verify");
  await inspector.getByRole("textbox", { name: "Command" }).fill("echo verify");
  await inspector.getByRole("button", { name: "Add job", exact: true }).click();
  await inspector.getByRole("heading", { name: "verify" }).waitFor();
  await app.getByRole("group", { name: "Edge from build to verify" }).waitFor();
  await app
    .getByRole("group", { name: "Edge from build to typecheck" })
    .waitFor();

  const selected = app.getByRole("group", { name: "Edge from build to test" });
  await selected.press("Enter");
  await app
    .getByRole("button", { name: "Insert job between build and test" })
    .click();
  await inspector.getByLabel("Job ID").fill("release_verify");
  await inspector
    .getByRole("textbox", { name: "Command" })
    .fill("echo release");
  const previewInsertion = inspector.getByRole("button", {
    name: "Preview insertion",
  });
  const insertionDiff = inspector.getByLabel("Dependency insertion diff");
  await previewInsertion.click();
  assert.match(
    await insertionDiff.textContent(),
    /^-    needs: build\n\+    needs: release_verify$/m,
  );
  assert.match(
    await insertionDiff.textContent(),
    /^\+  release_verify:[\s\S]*\+      - build/m,
  );
  await inspector
    .getByRole("textbox", { name: "Command" })
    .fill("echo reviewed release");
  assert.equal(await insertionDiff.count(), 0);
  await previewInsertion.click();
  await inspector
    .getByRole("button", { name: "Insert job", exact: true })
    .click();
  await inspector.getByRole("heading", { name: "release_verify" }).waitFor();
  await app
    .getByRole("group", { name: "Edge from build to release_verify" })
    .waitFor();
  await app
    .getByRole("group", { name: "Edge from release_verify to test" })
    .waitFor();
  assert.equal(await selected.count(), 0);
  assert.equal(
    await app
      .getByRole("group", { name: "Edge from build to typecheck" })
      .count(),
    1,
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "?scene=checks&theme=dark");
  await shot("mobile", app.locator(".inline-card:has(h1)"));
  console.log(
    "Verified exact step logs, search, error jump, history, rerun boundaries and receipt, dispatch inputs, inline checks, source-linked security lint, stem controls, and reviewed edge insertion.",
  );
} finally {
  await browser.close();
  server.close();
}
