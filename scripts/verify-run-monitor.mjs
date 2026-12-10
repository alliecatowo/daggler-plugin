import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createDesignServer } from "./preview-design.mjs";

const server = createDesignServer();
const browser = await chromium.launch();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const app = page.frameLocator("iframe");
  const tracker = app.getByRole("region", { name: "Run tracker" });

  async function openRun(fixture = "") {
    await page.goto(url + "/live/?scene=active" + fixture);
    await app.getByRole("button", { name: "Inspect attempt" }).click();
    await app.getByRole("region", { name: "Run details" }).waitFor();
  }

  await openRun();
  await app
    .getByRole("button", { name: "Track in picture-in-picture" })
    .click();
  await tracker.getByText("in progress", { exact: true }).waitFor();
  await tracker.getByText("Run 90 · Attempt 2").waitFor();
  assert.equal(
    await app.getByRole("button", { name: "Open on GitHub" }).count(),
    0,
  );
  await page.clock.fastForward(15_000);
  await tracker.getByText("success", { exact: true }).waitFor();
  await tracker.getByRole("button", { name: "Return to run" }).click();
  await app.getByRole("button", { name: "Open on GitHub" }).waitFor();
  await app
    .locator(".ci-section-title")
    .getByText("success", { exact: true })
    .waitFor();

  await openRun("&monitor=denied");
  await app
    .getByRole("button", { name: "Track in picture-in-picture" })
    .click();
  await tracker.getByText(/Picture-in-picture was unavailable/).waitFor();
  await tracker.getByText("in progress", { exact: true }).waitFor();
  await tracker.getByRole("button", { name: "Stop tracking" }).click();
  await tracker.waitFor({ state: "hidden" });

  await openRun("&monitor=absent");
  await app.getByRole("button", { name: "Track run", exact: true }).click();
  await tracker.getByText("in progress", { exact: true }).waitFor();
  assert.equal(
    await tracker.getByText(/Picture-in-picture was unavailable/).count(),
    0,
  );

  await openRun("&monitor=mismatch");
  await app
    .getByRole("button", { name: "Track in picture-in-picture" })
    .click();
  await tracker.getByText(/returned a different run or attempt/).waitFor();
  await tracker.getByText("queued", { exact: true }).waitFor();
  await tracker.getByText("Run 90 · Attempt 2").waitFor();
  assert.equal(await tracker.getByText(/Attempt 3/).count(), 0);
  console.log(
    "Verified simulated host picture-in-picture, exact attempt refresh, completion, close, denied and absent modes, and a mismatched attempt.",
  );
} finally {
  await browser.close();
  server.close();
}
