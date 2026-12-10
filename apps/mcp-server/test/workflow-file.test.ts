import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createWorkflowFile } from "../src/workflow-file.ts";

const file = {
  path: ".github/workflows/ci.yml",
  source:
    "name: CI\non: push\njobs: {test: {runs-on: ubuntu-latest, steps: [{run: npm test}]}}\n",
};
test("a reviewed workflow is created in the paired checkout exactly once", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "daggler-create-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const created = await Promise.allSettled([
    createWorkflowFile(root, file),
    createWorkflowFile(root, file),
  ]);
  assert.equal(created.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await readFile(join(root, file.path), "utf8"), file.source);
  await assert.rejects(
    createWorkflowFile(root, {
      ...file,
      source: file.source.replace("npm test", "echo alternate"),
    }),
    /already exists/,
  );
  assert.equal(await readFile(join(root, file.path), "utf8"), file.source);
  await assert.rejects(
    createWorkflowFile(root, {
      ...file,
      path: ".github/workflows/../../outside.yml",
    }),
  );
});
test("a redirected workflow directory is refused", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "daggler-dir-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(tmpdir(), join(root, ".github"), "dir");
  await assert.rejects(
    createWorkflowFile(root, file),
    /inside the paired checkout/,
  );
});
