import assert from "node:assert/strict";
import { runDesignSession } from "./lib/design-harness.mjs";

const capture = process.argv.includes("--capture");
await runDesignSession(
  async ({ server, page }) => {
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
    const previewSteps = app.getByRole("list", { name: "Typecheck steps" });
    assert.equal(
      await previewSteps.locator('[data-tone="success"]').count(),
      2,
    );
    assert.match(
      await previewSteps.getByRole("listitem").last().innerText(),
      /Check types[\s\S]*Failed/,
    );
    await app.getByRole("button", { name: "Read failed step" }).click();
    await shot(
      "log-reader",
      app.getByRole("region", { name: "Redacted log reader" }),
    );
    await app.getByText(/Partial log/).waitFor();
    assert.equal(await app.getByText(/Repair target/).count(), 0);
    const find = app.getByRole("searchbox", { name: "Find in redacted log" });
    await find.fill("assignable");
    assert.equal(await app.locator(".log-record").count(), 1);
    await app.getByRole("button", { name: "Jump to error" }).click();
    assert.equal(await find.inputValue(), "");
    await app.locator(".log-record:focus").waitFor();
    await app.getByRole("button", { name: "Back", exact: true }).click();
    const runDetails = app.getByRole("region", { name: "Run details" });
    assert.match(
      await runDetails
        .locator('time[datetime="2026-12-10T10:00:00Z"]')
        .innerText(),
      /^Started /,
    );
    assert.match(
      await runDetails
        .locator('time[datetime="2026-12-10T10:02:17Z"]')
        .innerText(),
      /^Updated /,
    );
    const build = runDetails.locator(".ci-job").filter({
      has: app.getByText("Build", { exact: true }),
    });
    const steps = build.locator(".step-log-list");
    const firstStep = steps.getByRole("button", { name: "Read log for Build" });
    assert.equal(await steps.evaluate((details) => details.open), false);
    await steps.locator("summary").press("Enter");
    await firstStep.press("Enter");
    await app.getByRole("region", { name: "Redacted log reader" }).waitFor();
    await app.getByRole("button", { name: "Back", exact: true }).press("Enter");
    await firstStep.and(steps.locator("button:focus")).waitFor();
    assert.equal(await steps.evaluate((details) => details.open), true);
    await runDetails.getByText("Run 89 · Attempt 2", { exact: true }).waitFor();
    await app.getByRole("button", { name: "Attempt 1", exact: true }).click();
    await runDetails.getByText("Run 89 · Attempt 1", { exact: true }).waitFor();
    assert.equal(
      await runDetails
        .getByRole("button", { name: "Review workflow rerun" })
        .count(),
      0,
    );
    await app.getByRole("button", { name: "Back", exact: true }).click();
    const rerun = app.getByRole("region", {
      name: "Review GitHub Actions rerun",
    });
    const failedJob = runDetails
      .locator(".ci-job")
      .filter({ hasText: "Typecheck" });
    const jobReview = runDetails.getByRole("button", {
      name: "Review GitHub Actions rerun for Typecheck",
    });
    await failedJob
      .getByRole("button", {
        name: "Review GitHub Actions rerun for Typecheck",
      })
      .waitFor();
    assert.equal(
      await runDetails
        .getByRole("button", { name: /^Review GitHub Actions rerun for / })
        .count(),
      1,
    );
    await jobReview.click();
    await rerun
      .getByRole("heading", { name: "Rerun failed GitHub Actions job" })
      .waitFor();
    await rerun.getByText("Typecheck · 301", { exact: true }).waitFor();
    await rerun.getByText("89 · attempt 2", { exact: true }).waitFor();
    await app.getByRole("button", { name: "Back", exact: true }).click();
    await runDetails
      .getByRole("button", { name: "Review workflow rerun" })
      .click();
    await shot("rerun", rerun);
    await app.getByRole("button", { name: "Confirm rerun" }).click();
    await app.getByText(/Fixture receipt/).waitFor();
    await page.goto(url + "?scene=failure&attempts=3");
    await app.getByRole("button", { name: "Read failed step" }).click();
    await app.getByRole("region", { name: "Redacted log reader" }).waitFor();
    await app.getByRole("button", { name: "Back", exact: true }).click();
    await app.getByRole("button", { name: "Workflow at this commit" }).click();
    await app.getByRole("button", { name: "Attempt #2", exact: true }).click();
    const history = app.getByRole("group", { name: "Run attempts" });
    await history
      .getByRole("button", { name: "Latest attempt #3 Cancelled" })
      .waitFor();
    await history
      .getByRole("button", { name: /^Attempt #2/, pressed: true })
      .waitFor();
    assert.equal(await history.getByRole("button").count(), 3);
    await history
      .getByRole("button", { name: "Attempt #1", exact: true })
      .click();
    await app.getByRole("button", { name: "Attempt #1", exact: true }).click();
    await history
      .getByRole("button", { name: "Attempt #1 Passed", pressed: true })
      .waitFor();
    await history
      .getByRole("button", { name: "Latest attempt #3 Cancelled" })
      .click();
    await app
      .getByRole("button", { name: "Attempt #3", exact: true })
      .waitFor();
    await page.goto(url + "?scene=history");
    await shot("history", app.locator(".inline-card:has(h1)"));
    const recent = app.getByRole("list", { name: "Recent runs" });
    assert.doesNotMatch(
      await recent.innerText(),
      /Attempt 1|#89|#88|Workflow #34/,
    );
    assert.equal(
      await recent.locator('[data-tone="success"]').innerText(),
      "Passed",
    );
    assert.equal(
      await recent.locator('[data-tone="failure"]').innerText(),
      "Failed",
    );
    await recent.getByRole("button", { name: /Run #12 · Attempt 2/ }).click();
    await app.getByRole("button", { name: "Run workflow…" }).click();
    await app.getByLabel("suite").selectOption("1");
    await app.getByRole("button", { name: "Review dispatch" }).click();
    await app.getByText("full", { exact: true }).waitFor();
    await page.goto(url + "?scene=scoped");
    await app
      .locator(".inline-card")
      .getByText(/PR #17 · main/)
      .waitFor();
    assert.equal(
      await app.locator('[aria-description*="Run ID 88 "]').count(),
      0,
    );
    assert.equal(
      await app.getByRole("button", { name: "Browse repositories" }).count(),
      0,
    );
    await app.getByRole("button", { name: "Explore runs" }).click();
    const list = app.getByRole("region", { name: "Workflow runs" });
    await list.getByText("Workflow #34 · PR #17 · main").waitFor();
    await list.getByRole("button", { name: "Next", exact: true }).click();
    await list.getByText("1 verified on page 2").waitFor();
    await list.getByText("CI · release candidate", { exact: true }).waitFor();
    await list.getByRole("button", { name: "Inspect", exact: true }).click();
    await app.getByRole("button", { name: "Attempt 1", exact: true }).click();
    await app.getByRole("button", { name: "Run history" }).click();
    await list.getByText("Workflow #34 · PR #17 · main").waitFor();
    await list.getByText("1 verified on page 2").waitFor();
    await list.getByText("CI · release candidate", { exact: true }).waitFor();
    assert.equal(await list.getByRole("listitem").count(), 1);
    await list.getByRole("button", { name: "Browse workflows" }).click();
    const catalog = app.getByRole("region", { name: "Repository workflows" });
    await catalog.getByText(".github/workflows/nightly.yml").waitFor();
    await shot("workflow-catalog", app.locator(".viewer"));
    await catalog
      .getByRole("button", {
        name: "View runs for Nightly checks · workflow 78",
      })
      .click();
    await list
      .getByText("No verified runs for PR #17 on this provider page.")
      .waitFor();
    await list.getByText("Workflow #78 · PR #17 · main").waitFor();
    await app.getByRole("button", { name: "Back", exact: true }).click();
    await catalog
      .getByRole("button", { name: "View runs across workflows", exact: true })
      .click();
    await list.getByText("PR #17 · main", { exact: true }).waitFor();
    await list.getByText("Change run scope").click();
    await list.getByLabel("Pull request", { exact: true }).fill("");
    await list.getByRole("button", { name: "Apply filters" }).click();
    await list.getByText("Showing 20 of 21").waitFor();
    await page.goto(url + "?scene=passed");
    await shot("passed", app.locator(".inline-card:has(h1)"));
    await page.goto(url + "?scene=checks");
    await shot("checks", app.locator(".inline-card:has(h1)"));
    const checks = app.getByRole("list", { name: "Check runs" });
    await checks.getByRole("button", { name: /Typecheck/ }).waitFor();
    const preview = checks
      .getByRole("listitem")
      .filter({ hasText: "Preview CI" });
    assert.match(await preview.innerText(), /success/);
    assert.equal(await preview.getByRole("button").count(), 0);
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
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url + "?scene=checks&theme=dark");
    await shot("mobile", app.locator(".inline-card:has(h1)"));
    console.log(
      "Verified scoped chat entry, workflow discovery, exact attempt return, explicit scope changes, exact step log, search, error jump, history, provider timestamps, historical attempt restrictions, rerun review and receipt, dispatch inputs, inline check runs and source-linked security lint.",
    );
  },
  {
    contextOptions: {
      viewport: { width: 1160, height: 900 },
      deviceScaleFactor: 1.25,
    },
  },
);
