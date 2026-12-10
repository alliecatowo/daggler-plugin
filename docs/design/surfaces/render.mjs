// From the repository root: mise exec -- node docs/design/surfaces/render.mjs
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const bundled = await build({
  stdin: {
    contents:
      'export {inspectWorkflow,applyWorkflowEdit,createWorkflowDiff} from "./src/index.ts"; export {parseDocument,stringify} from "yaml"',
    loader: "ts",
    sourcefile: "fixture.ts",
    resolveDir: resolve("packages/workflow"),
  },
  bundle: true,
  globalName: "DagglerInspector",
  platform: "browser",
  minify: true,
  legalComments: "inline",
  write: false,
});
const licenses = await Promise.all(
  ["yaml", "zod", "diff"].map(
    async (name) =>
      name +
      "\n" +
      (await readFile(
        "packages/workflow/node_modules/" + name + "/LICENSE",
        "utf8",
      )),
  ),
);
await writeFile(
  "docs/design/surfaces/inspector.min.js",
  "/* Generated browser build of the repository workflow inspector and edit engine.\n" +
    licenses.join("\n") +
    "*/\n// prettier-ignore\n" +
    bundled.outputFiles[0].text,
);
await mkdir("docs/design/surfaces/captures", { recursive: true });
const dir = "docs/design/surfaces/";
const url = pathToFileURL(resolve(dir + "index.html")).href;
const css = await readFile(dir + "atlas.css", "utf8");
const b = await chromium.launch();
const p = await b.newPage({
  viewport: { width: 1320, height: 900 },
  deviceScaleFactor: 1.2,
});
const sheet = await b.newPage({
  viewport: { width: 1180, height: 900 },
  deviceScaleFactor: 1.2,
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
p.setDefaultTimeout(4500);
const field = (n) => p.locator('[data-field="' + n + '"]');
const press = async (action) => {
  const btn = p.locator('[data-do="' + action + '"]').first();
  await btn.focus();
  await p.keyboard.press("Enter");
};
const open = async (id) => {
  if (p.url() === url + "#" + id) await p.reload();
  else await p.goto(url + "#" + id);
  await p.locator("#stage .window").waitFor();
};
const capture = async (entry) => {
  await sheet.setContent(
    '<meta charset="utf-8"><style>' +
      css +
      '</style><main class="sheet"><p>Daggler &nbsp; / &nbsp; ' +
      entry.group +
      "</p><h1>" +
      entry.title +
      "</h1><p>" +
      entry.intent +
      '</p><section id="stage" style="min-height:300px">' +
      entry.html +
      '</section><div class="legend"><strong>' +
      entry.status +
      "</strong><span>Illustrated host · local fixture</span></div></main>",
  );
  await sheet
    .locator("main")
    .screenshot({ path: dir + "captures/" + entry.id + ".png" });
};
try {
  await open("work-lint");
  const yaml = field("buffer");
  const original = await yaml.inputValue();
  await press("fs:line-5");
  assert.match(
    await yaml.evaluate((el) =>
      el.value.substring(el.selectionStart, el.selectionEnd),
    ),
    /needs/,
  );
  await yaml.fill(original.replace("    needs: prep\n", ""));
  await p.getByText("No issues", { exact: true }).waitFor();
  await press("fs:undo");
  assert.equal(await yaml.inputValue(), original);
  await press("fs:fix-0");
  await p.getByText("No issues", { exact: true }).waitFor();
  assert.ok(!(await yaml.inputValue()).includes("needs: prep"));
  await press("fs:undo");
  assert.equal(await yaml.inputValue(), original);
  await press("fs:fix-0");
  await press("fs:review");
  await press("fs:save");
  await p.getByText("Saved fixture revision 5.").waitFor();
  await open("malformed");
  assert.ok((await p.locator(".issue-row").count()) > 0);
  await field("buffer").fill(
    (await field("buffer").inputValue()).replace("on: [push", "on: push"),
  );
  await p.getByText("No issues", { exact: true }).waitFor();
  await open("work-readonly");
  assert.equal(await field("buffer").getAttribute("readonly"), "");
  await press("fs:copy");
  assert.equal(await field("buffer").getAttribute("readonly"), null);
  await field("buffer").fill(original);
  await press("fs:review");
  await press("fs:save");
  await p.getByText("Private draft saved.").waitFor();
  await open("work-conflict");
  assert.equal(
    await p.getByRole("button", { name: "Save revision 5" }).count(),
    0,
  );
  await press("fs:keep-copy");
  assert.match(await field("buffer").inputValue(), /npm run test:ci/);
  await open("work-conflict");
  await press("fs:discard");
  assert.match(await field("buffer").inputValue(), /macos-latest/);
  await open("codex-source");
  await press("toggle:chooser");
  await press("go:codex-eligible");
  await press("fs:handler");
  await press("go:codex-file");
  await p.getByRole("button", { name: /Daggler.*YAML workspace/ }).waitFor();
  await open("unsupported");
  await press("fs:unsupported-md");
  await p
    .getByText("The Daggler file handler accepts .yml and .yaml.")
    .waitFor();
  await open("host-support");
  await press("fs:platform-codex");
  await p.getByRole("rowheader", { name: "Local stdio" }).waitFor();
  const entries = [];
  const cases = await p.evaluate(() => catalog);
  for (const [id, group, title, intent, status] of cases) {
    await open(id);
    switch (id) {
      case "failure":
        await press("toggle:logs");
        break;
      case "success":
        await press("toggle:jobs");
        break;
      case "check":
        break;
      case "mention":
        await field("query").fill("218");
        break;
      case "attachment":
        await press("toggle:ref");
        break;
      case "global":
        await press("browse");
        break;
      case "build":
        await press("open-block");
        break;
      case "work-file":
        await press("open-file");
        await field("runner").selectOption("macos-latest");
        await press("save-file");
        break;
      case "codex-source":
        await press("toggle:chooser");
        break;
      case "codex-eligible":
        await press("fs:handler");
        break;
      case "work-repair":
        await press("fs:fix-0");
        await press("fs:review");
        break;
      case "form":
        await press("preview-block");
        break;
      case "task":
        await press("watch");
        break;
      case "dot":
        await press("toggle:diff");
        break;
    }
    const html = await p.locator("#stage").evaluate((el) => {
      const clone = el.cloneNode(true);
      clone
        .querySelectorAll("textarea")
        .forEach(
          (t, i) => (t.textContent = el.querySelectorAll("textarea")[i].value),
        );
      return clone.innerHTML;
    });
    const record = { id, group, title, intent, status, html };
    entries.push(record);
    await capture(record);
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 850 });
      assert.ok(
        await p.evaluate(() => document.body.scrollWidth <= innerWidth),
        id + " overflow at " + width,
      );
    }
    await p.setViewportSize({ width: 1320, height: 900 });
  }
  for (const [name, title, ids] of [
    [
      "file-editor-sheet",
      "File viewers and editing",
      ["codex-source", "codex-eligible", "work-lint", "work-repair"],
    ],
    [
      "file-recovery-sheet",
      "File recovery and host support",
      [
        "work-conflict",
        "work-readonly",
        "malformed",
        "unsupported",
        "host-support",
      ],
    ],
  ]) {
    await sheet.setContent(
      '<meta charset="utf-8"><style>' +
        css +
        '</style><main class="sheet"><p>Daggler &nbsp; / &nbsp; File studies</p><h1>' +
        title +
        '</h1><p>Illustrated host contexts · local fixtures</p><div class="plate">' +
        ids
          .map((id) => {
            const e = entries.find((v) => v.id === id);
            return (
              '<div class="sample"><h3>' +
              e.title +
              "</h3>" +
              e.html +
              '<p style="font-size:10px">' +
              e.status +
              "</p></div>"
            );
          })
          .join("") +
        "</div></main>",
    );
    await sheet.locator("main").screenshot({ path: dir + name + ".png" });
  }
  assert.deepEqual(errors, []);
  console.log(
    cases.length +
      " individual PNGs, two file sheets; Enter-only action navigation, exact line selection, actual workflow inspection and repair, save, undo, readonly, unsupported, malformed and conflict recovery checks passed. All atlas cases fit 320px and 390px.",
  );
} finally {
  await b.close();
}
