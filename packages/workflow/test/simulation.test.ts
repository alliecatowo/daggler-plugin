import assert from "node:assert/strict";
import { test } from "node:test";
import {
  inspectWorkflow,
  createWorkflowSimulation,
  type SimulationFixture,
} from "../src/index.ts";

const jobs = `jobs:
  check:
    runs-on: linux
    steps: [{run: make}]
  package:
    needs: check
    runs-on: linux
    steps: [{run: pack}]
  notify:
    needs: package
    if: always()
    runs-on: linux
    steps: [{run: notify}]
  docs:
    if: github.actor == 'owner'
    runs-on: linux
    steps: [{run: docs}]`;
function plan(
  on: string,
  fixture: Partial<SimulationFixture> = {},
  body = jobs,
) {
  const source = `on: ${on}\n${body}`;
  return (
    createWorkflowSimulation(source, inspectWorkflow(source))?.evaluate({
      event: "push",
      branch: "main",
      ...fixture,
    }) ?? null
  );
}
test("models event selection, parallel stages and injected failure while preserving unknown job conditions", () => {
  const planResult = plan("{push: {branches: [main, 'release/*']}}", {
    failedJob: "check",
  });
  assert.equal(planResult?.trigger.state, "matched");
  assert.deepEqual(
    planResult?.stages.map((stage) =>
      stage.map(({ id, state }) => [id, state]),
    ),
    [
      [
        ["check", "failure"],
        ["docs", "conditional"],
      ],
      [["package", "skipped"]],
      [["notify", "eligible"]],
    ],
  );
  assert.equal(plan("pull_request")?.trigger.state, "excluded");
  assert.ok(
    plan("pull_request")
      ?.stages.flat()
      .every((job) => job.state === "skipped"),
  );
});
test("evaluates supported branch filters and opened pull requests conservatively", () => {
  assert.equal(
    plan("{pull_request: {branches: [main], types: [opened]}}", {
      event: "pull_request",
    })?.trigger.state,
    "matched",
  );
  assert.equal(
    plan("{pull_request: {types: [closed]}}", { event: "pull_request" })
      ?.trigger.state,
    "excluded",
  );
  assert.equal(
    plan("{push: {branches-ignore: ['dev/**']}}", { branch: "dev/team/test" })
      ?.trigger.state,
    "excluded",
  );
  assert.equal(
    plan("{push: {branches: ['dev/*']}}", { branch: "dev/team/test" })?.trigger
      .state,
    "excluded",
  );
  assert.equal(plan("{push: {tags: ['v*']}}")?.trigger.state, "excluded");
  assert.equal(
    plan("{push: {branches: ['v[0-9]']}}")?.trigger.state,
    "unknown",
  );
  assert.equal(plan("{push: {paths: ['src/**']}}")?.trigger.state, "unknown");
  assert.equal(
    plan("{workflow_dispatch: {inputs: {label: {required: true}}}}", {
      event: "workflow_dispatch",
    })?.trigger.state,
    "unknown",
  );
});
test("rejects structurally invalid graphs and unresolved dependencies", () => {
  assert.equal(
    plan("push", {}, jobs.replace("needs: check", "needs: missing")),
    null,
  );
  assert.equal(
    plan("push", {}, jobs.replace("  check:", "  check:\n    needs: package")),
    null,
  );
});

test("evaluates changed paths, including exclusions and nested files", () => {
  const fixture = { changedPaths: ["docs/README.md", "src/pkg/cli.ts"] };
  assert.equal(
    plan("{push: {paths: ['src/**']}}", fixture)?.trigger.state,
    "matched",
  );
  assert.equal(
    plan("{push: {paths-ignore: ['docs/**']}}", fixture)?.trigger.state,
    "matched",
  );
  assert.equal(
    plan("{push: {paths: ['lib/**']}}", fixture)?.trigger.state,
    "excluded",
  );
  assert.equal(
    plan("{push: {paths-ignore: ['src/**','docs/**']}}", fixture)?.trigger
      .state,
    "excluded",
  );
});
