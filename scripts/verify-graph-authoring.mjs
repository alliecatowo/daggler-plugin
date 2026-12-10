import assert from "node:assert/strict";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { createDesignServer } from "./preview-design.mjs";

const server = createDesignServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await chromium.launch();
const url = "http://127.0.0.1:" + server.address().port;
const edge = (app, from, to) =>
  app.getByLabel("Dependency from " + from + " to " + to, { exact: true });
const opacity = (locator) =>
  locator.evaluate((element) => getComputedStyle(element).opacity);
try {
  const page = await browser.newPage({
    viewport: { width: 1160, height: 900 },
  });
  page.setDefaultTimeout(5000);
  await page.goto(url + "/live/?scene=file");
  const app = page.frameLocator("iframe");
  await app.getByRole("button", { name: "Graph", exact: true }).click();
  const build = app.getByLabel("Inspect Build job", { exact: true });
  const outlet = build.locator(".atlas-outlet");
  await build.hover();
  assert.equal(await opacity(outlet), "1");
  await build.getByRole("button", { name: "Add job after Build" }).click();
  await app.getByRole("heading", { name: "Add job after build" }).waitFor();
  await app.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await app.locator(".atlas-job").count(), 3);

  const original = edge(app, "build", "test");
  await original.focus();
  assert.equal(await opacity(original.locator(".atlas-edge-outlet")), "1");
  await original
    .getByRole("button", { name: "Insert job between build and test" })
    .press("Enter");
  await app.getByRole("textbox", { name: "Job ID" }).fill("gate");
  await app
    .getByRole("textbox", { name: "Command", exact: true })
    .fill("echo gate");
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
  assert.match(yaml.join("\n"), /\brun: echo gate\b/);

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

  const touchPage = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  touchPage.setDefaultTimeout(5000);
  await touchPage.goto(url + "/live/?scene=file");
  const touch = touchPage.frameLocator("iframe");
  await touch.getByRole("button", { name: "Graph", exact: true }).tap();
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
  await touchEdge
    .getByRole("button", { name: "Insert job between build and test" })
    .tap();
  await touch
    .getByRole("heading", { name: "Insert job between build and test" })
    .waitFor();
  console.log(
    "Verified pointer and touch job stems, keyboard and touch edge insertion, preserved neighboring dependency, edited YAML and read-only commit graph in the local host fixture.",
  );
} finally {
  await browser.close();
  server.close();
}
