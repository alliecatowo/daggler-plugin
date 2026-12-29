import assert from "node:assert/strict";
import { runDesignSession } from "./lib/design-harness.mjs";

await runDesignSession(
  async ({ server, page, pageErrors: errors }) => {
    page.setDefaultTimeout(6000);
    await page.goto(
      "http://127.0.0.1:" + server.address().port + "/workspace/",
    );
    const app = page.frameLocator("iframe"),
      shelf = app.getByRole("region", { name: "Workflow field editor" });
    await shelf
      .getByRole("heading", { name: "Node versions", exact: true })
      .waitFor();
    await shelf.getByLabel("Target job").selectOption("test");
    await shelf
      .getByText(
        "GitHub runs this job once for each resulting combination of matrix values.",
      )
      .waitFor();
    const matrixKey = shelf.getByRole("textbox", { name: "Matrix key" });
    await matrixKey.fill("node-version");
    await shelf.getByRole("textbox", { name: "Add Node version" }).waitFor();
    await matrixKey.fill("architecture");
    await shelf
      .getByRole("heading", { name: "Values for architecture" })
      .waitFor();
    await shelf
      .getByRole("textbox", { name: "Add value for architecture" })
      .waitFor();
    await matrixKey.fill("node");
    await shelf.getByRole("button", { name: "About the matrix key" }).focus();
    await app
      .getByRole("tooltip")
      .getByText(/expressions such as matrix.node/)
      .waitFor();
    await shelf.getByRole("textbox", { name: "Add Node version" }).fill("26");
    await shelf.getByRole("button", { name: "Add", exact: true }).click();
    const proposed = shelf.getByRole("list", {
      name: "Proposed matrix values",
    });
    assert.deepEqual(await proposed.getByRole("listitem").allTextContents(), [
      "22",
      "24",
      "26",
    ]);
    await shelf.getByRole("button", { name: "Add field", exact: true }).click();
    await shelf
      .getByRole("status")
      .filter({ hasText: "Applied to the workflow" })
      .waitFor();
    const count = await shelf.getByLabel("YAML fragment").innerText();
    assert.match(count, /\b26\b/);
    if (process.argv.includes("--capture"))
      await shelf.screenshot({ path: "docs/design/workspace/fields.png" });
    await shelf
      .getByRole("searchbox", { name: "Find a field" })
      .fill("Job timeout");
    await shelf
      .getByRole("spinbutton", { name: "Job timeout", exact: true })
      .fill("14");
    await shelf.getByRole("button", { name: "Add field", exact: true }).click();
    await shelf
      .getByRole("status")
      .filter({ hasText: "Applied to the workflow" })
      .waitFor();
    await shelf.getByRole("button", { name: "Open YAML", exact: true }).click();
    const source = await app
      .locator(".cm-content[contenteditable=true]")
      .innerText();
    assert.match(source, /timeout-minutes: 14/);
    assert.match(source, /- 26/);
    await app.getByRole("button", { name: "Run", exact: true }).click();
    await app.getByRole("button", { name: /^Simulate/ }).click();
    await app.getByRole("region", { name: "Event simulation" }).waitFor();
    await app.getByRole("button", { name: "Fields", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await shelf.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await page.setViewportSize({ width: 1160, height: 900 });
    await page.goto(
      "http://127.0.0.1:" + server.address().port + "/live/?scene=file",
    );
    const editor = app.getByRole("textbox", { name: "Workflow YAML" });
    const yaml = `name: Guard fixture
on:
  push:
    branches: [main]
jobs:
  test:
    name: Test
    runs-on: [self-hosted, linux]
    container:
      image: node:24
      credentials:
        username: alice
        password: FAKE_REGISTRY_PASSWORD
    steps:
      - run: npm test
`;
    await editor.fill(yaml);
    await app.getByRole("button", { name: "Fields", exact: true }).click();
    const finder = shelf.getByRole("searchbox", { name: "Find a field" });
    await finder.fill("Runner label");
    await shelf
      .getByRole("heading", { name: "Runner label", exact: true })
      .waitFor();
    await shelf
      .getByText("Edit this YAML value in the source editor.")
      .waitFor();
    assert.equal(await shelf.getByLabel("YAML fragment").count(), 0);
    await finder.fill("Trigger events");
    await shelf
      .getByText("Edit this YAML value in the source editor.")
      .waitFor();
    assert.doesNotMatch(await shelf.innerText(), /\[object Object\]/);
    await finder.fill("Credential reference");
    await shelf
      .getByText(
        "Replace the registry password with a GitHub secret reference in YAML.",
      )
      .waitFor();
    assert.doesNotMatch(await shelf.innerText(), /FAKE_REGISTRY_PASSWORD/);
    assert.equal(await shelf.getByLabel("YAML fragment").count(), 0);
    await finder.fill("Registry username");
    await shelf
      .getByRole("textbox", { name: "Registry username" })
      .fill("new-user");
    assert.equal(await shelf.getByText("Review diff").count(), 0);
    await shelf.getByRole("button", { name: "Open YAML", exact: true }).click();
    assert.match(await editor.innerText(), /FAKE_REGISTRY_PASSWORD/);

    await editor.fill(
      [
        "name: Field prerequisites",
        "on: [push, workflow_call]",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-latest",
        "    outputs:",
        "      bundle: fixture",
        "    steps:",
        "      - run: echo fixture # preserve",
      ].join("\n"),
    );
    await app.getByRole("button", { name: "Fields", exact: true }).click();
    const chooseField = async (path) => {
      await finder.fill(path);
      await shelf
        .getByRole("navigation", { name: "Fields", exact: true })
        .getByText(path, { exact: true })
        .click();
    };
    const addField = shelf.getByRole("button", {
      name: "Add field",
      exact: true,
    });
    for (const { field, prerequisite, guidance } of [
      {
        field: "concurrency.cancel-in-progress",
        prerequisite: "concurrency.group",
        guidance: "Set Concurrency group first.",
      },
      {
        field: "jobs.test.concurrency.cancel-in-progress",
        prerequisite: "jobs.test.concurrency.group",
        guidance: "Set Concurrency group first.",
      },
      {
        field: "on.workflow_call.outputs.bundle.description",
        prerequisite: "on.workflow_call.outputs.bundle.value",
        guidance: "Set Published output first for this output name.",
      },
    ]) {
      await chooseField(field);
      await shelf.getByRole("status").getByText(guidance).waitFor();
      assert.equal(await addField.isEnabled(), false);
      await chooseField(prerequisite);
      await addField.click();
      await shelf
        .getByText("Applied to the workflow.", { exact: true })
        .waitFor();
      await chooseField(field);
      await addField.click();
      await shelf
        .getByText("Applied to the workflow.", { exact: true })
        .waitFor();
    }
    await shelf.getByRole("button", { name: "Open YAML", exact: true }).click();
    const balanced = await editor.innerText();
    assert.equal(balanced.match(/cancel-in-progress: true/g)?.length, 2);
    assert.match(balanced, /description: Name of the generated bundle/);
    assert.match(balanced, /# preserve/);

    await editor.fill(
      [
        "name: Registry and matrix fixture",
        "on: push",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    container: {image: node:24} # preserve container",
        "    services:",
        "      db: {image: postgres:17} # preserve service",
        "    steps:",
        "      - run: echo fixture",
      ].join("\n"),
    );
    await app.getByRole("button", { name: "Fields", exact: true }).click();
    for (const path of [
      "jobs.test.container.credentials",
      "jobs.test.services.db.credentials",
    ]) {
      await chooseField(path + ".username");
      await shelf
        .getByText("Use Registry credentials to set both fields together.")
        .waitFor();
      assert.equal(await addField.isEnabled(), false);
      await chooseField(path);
      await shelf
        .getByRole("textbox", { name: "Registry username", exact: true })
        .fill("fixture-user");
      const password = shelf.getByRole("textbox", {
        name: "Password secret reference",
      });
      await password.fill("FAKE_REJECTED_LITERAL");
      await shelf.getByText(/Use a GitHub secret reference/).waitFor();
      assert.equal(await addField.isEnabled(), false);
      assert.equal(await shelf.getByLabel("YAML fragment").count(), 0);
      assert.equal(await shelf.getByText("Review diff").count(), 0);
      await password.fill("$" + "{{ secrets.REGISTRY_TOKEN }}");
      await addField.click();
      await shelf
        .getByText("Applied to the workflow.", { exact: true })
        .waitFor();
    }
    const exclusion = "jobs.test.strategy.matrix.exclude";
    await chooseField(exclusion);
    await shelf
      .getByText(
        "Add matrix values for this job before excluding combinations.",
      )
      .waitFor();
    assert.equal(await addField.isEnabled(), false);
    await chooseField("jobs.test.strategy.matrix.node");
    await addField.click();
    await shelf
      .getByText("Applied to the workflow.", { exact: true })
      .waitFor();
    await chooseField(exclusion);
    await shelf
      .getByRole("textbox", { name: "Exclude combinations" })
      .fill('[{"node":22}]');
    await addField.click();
    await shelf
      .getByText("Applied to the workflow.", { exact: true })
      .waitFor();
    await shelf.getByRole("button", { name: "Open YAML", exact: true }).click();
    const assembled = await editor.innerText();
    assert.equal(assembled.match(/username: fixture-user/g)?.length, 2);
    assert.equal(
      assembled.match(/password:.*secrets.REGISTRY_TOKEN/g)?.length,
      2,
    );
    assert.doesNotMatch(assembled, /FAKE_REJECTED_LITERAL/);
    assert.match(assembled, /# preserve container/);
    assert.match(assembled, /# preserve service/);
    assert.match(assembled, /exclude:\s*-\s*node:\s*22/);
    assert.deepEqual(errors, []);
    console.log(
      "Verified matrix chips, typed fields on the selected job, two YAML edits, simulation, narrow layout, and source fallback for incompatible forms and literal registry passwords.",
    );
  },
  { contextOptions: { viewport: { width: 1210, height: 875 } } },
);
