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
      const node = document
        .querySelector("iframe")
        ?.contentDocument?.querySelector(".react-flow__node");
      return node && node.getBoundingClientRect().width > 100;
    },
    null,
    { timeout: 5000 },
  );
  await shot("canvas", app.locator(".viewer"));
  await app.getByRole("button", { name: /^Lint$/ }).click();
  await app.getByText("SEC_WRITE_ALL").waitFor();
  await shot("lint", app.locator(".viewer"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "?scene=checks&theme=dark");
  await shot("mobile", app.locator(".inline-card:has(h1)"));
  console.log(
    "Verified exact step log, search, error jump, history, historical attempt restrictions, rerun review and receipt, dispatch inputs, inline check runs and source-linked security lint.",
  );
} finally {
  await browser.close();
  server.close();
}
