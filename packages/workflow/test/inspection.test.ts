import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_WORKFLOW_SOURCE_LENGTH,
  WORKFLOW_EXAMPLE,
  inspectWorkflow,
} from "../src/index.ts";

test("projects fixture jobs and orders edges from prerequisite to dependent", () => {
  const inspection = inspectWorkflow(WORKFLOW_EXAMPLE);

  assert.equal(inspection.kind, "workflow");
  assert.equal(inspection.evidence, "static");
  assert.equal(inspection.name, "Pull request checks");
  assert.deepEqual(
    inspection.jobs.map((job) => job.id),
    ["build", "lint", "test", "verify"],
  );
  assert.deepEqual(inspection.edges, [
    { source: "build", target: "test" },
    { source: "lint", target: "verify" },
    { source: "test", target: "verify" },
  ]);
  assert.deepEqual(inspection.diagnostics, []);
});

test("reports invalid YAML with a source location and no parser excerpt", () => {
  const inspection = inspectWorkflow("on: [push\njobs: [example-raw-value");

  assert.equal(inspection.kind, "invalid");
  assert.deepEqual(inspection.jobs, []);
  assert.ok(inspection.diagnostics[0]?.line);
  assert.ok(!JSON.stringify(inspection).includes("example-raw-value"));
});

test("distinguishes unrelated YAML from malformed workflow-shaped YAML", () => {
  assert.equal(inspectWorkflow("servers: [web]").kind, "unsupported");
  const inspection = inspectWorkflow("on: push\njobs: []");

  assert.equal(inspection.kind, "invalid");
  assert.equal(inspection.diagnostics[0]?.code, "WORKFLOW_JOBS");
});

test("reports duplicate keys, self-dependencies, dangling dependencies and cycles", () => {
  const duplicate = inspectWorkflow(
    "on: push\njobs:\n  test: {}\n  test: {}\n",
  );
  assert.equal(duplicate.kind, "invalid");
  assert.equal(duplicate.diagnostics[0]?.code, "YAML_DUPLICATE_KEY");

  const cyclic = inspectWorkflow(`
on: push
jobs:
  build:
    needs: [test, missing]
    uses: ./.github/workflows/build.yml
  test:
    needs: [build, build, test]
    uses: ./.github/workflows/test.yml
`);
  assert.deepEqual(
    cyclic.diagnostics.map((diagnostic) => diagnostic.code),
    ["NEEDS_UNKNOWN", "NEEDS_DUPLICATE", "NEEDS_SELF", "NEEDS_CYCLE"],
  );
  assert.deepEqual(cyclic.edges, [
    { source: "test", target: "build" },
    { source: "build", target: "test" },
  ]);
  assert.equal(cyclic.diagnostics[0]?.line, 5);
});

test("inspects aliases and runner labels without returning command text", () => {
  const inspection = inspectWorkflow(`
on: push
jobs:
  build:
    runs-on: [self-hosted, linux]
    steps: &steps
      - run: echo private-command-argument
  test:
    runs-on:
      group: linux-runners
      labels: gpu
    steps: *steps
`);
  assert.deepEqual(inspection.diagnostics, []);
  assert.deepEqual(
    inspection.jobs.map((job) => job.runsOn),
    ["self-hosted, linux", "linux-runners, gpu"],
  );
  assert.deepEqual(inspection.jobs[1]?.steps, [
    { kind: "run", name: "Step 1" },
  ]);
  assert.ok(!JSON.stringify(inspection).includes("private-command-argument"));
});

test("limits input size and returns an error for unresolved aliases", () => {
  const large = inspectWorkflow("x".repeat(MAX_WORKFLOW_SOURCE_LENGTH + 1));
  assert.equal(large.diagnostics[0]?.code, "SOURCE_LIMIT");
  const unresolved = inspectWorkflow("on: push\njobs: *unknown");
  assert.equal(unresolved.kind, "invalid");
  assert.equal(unresolved.diagnostics[0]?.code, "YAML_STRUCTURE");
});
