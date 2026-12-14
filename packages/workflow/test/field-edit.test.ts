import assert from "node:assert/strict";
import test from "node:test";
import { parse } from "yaml";
import {
  applyWorkflowEdit,
  workflowFields,
  type FieldValue,
  type WorkflowEditCommand,
} from "../src/index.ts";

const source = [
  "name: CI # display",
  "on: [push, pull_request] # triggers",
  "jobs:",
  "  build:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: npm ci # preserve",
  "  test:",
  "    needs: build",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - run: npm test",
  "  package:",
  "    needs: [build, test] # join",
  "    runs-on: ubuntu-latest",
  "    steps: [{run: npm pack}]",
  "",
].join("\r\n");
function field(
  path: string,
  type: string,
  value: FieldValue,
  extra: Partial<Extract<WorkflowEditCommand, { type: "field.set" }>> = {},
): WorkflowEditCommand {
  return { type: "field.set", field: path + "#" + type, value, ...extra };
}
const edit = (commands: WorkflowEditCommand[], yaml = source) =>
  applyWorkflowEdit(
    { source: yaml, revision: 4 },
    { expectedRevision: 4, commands },
  );

test("field registry identifies every atlas control without collisions", () => {
  assert.equal(workflowFields.length, 97);
  assert.equal(new Set(workflowFields.map((f) => f.id)).size, 97);
});
test("typed fields compose against actual jobs and steps without rewriting unrelated source", () => {
  const r = edit([
    field("jobs.test.strategy.matrix.node", "typedList", [22, "24"], {
      jobId: "build",
    }),
    field("jobs.test.steps.0.timeout-minutes", "integer", 12, {
      jobId: "test",
      stepIndex: 0,
    }),
    field("jobs.test.env", "map", { CI: "true", JOBS: 3 }, { jobId: "test" }),
    field("on.pull_request.branches", "tokens", ["main"]),
  ]);
  assert.ok(r.ok, r.ok ? undefined : r.message);
  assert.deepEqual(parse(r.source).jobs.build.strategy.matrix.node, [22, "24"]);
  assert.deepEqual(parse(r.source).jobs.test.steps[0], {
    run: "npm test",
    "timeout-minutes": 12,
  });
  assert.deepEqual(parse(r.source).jobs.test.env, { CI: "true", JOBS: 3 });
  assert.deepEqual(parse(r.source).on, {
    push: null,
    pull_request: { branches: ["main"] },
  });
  for (const c of ["# display", "# triggers", "# preserve", "# join"])
    assert.ok(r.source.includes(c));
  assert.ok(!r.source.replaceAll("\r\n", "").includes("\n"));
  assert.equal(r.revision, 5);
});
test("fields refuse conflicting forms, attached comments, a missing job and invalid graph edits", () => {
  assert.equal(
    edit([
      field("jobs.test.steps.0.uses", "reference", "actions/checkout@v4", {
        jobId: "build",
        stepIndex: 0,
      }),
    ]).ok,
    false,
  );
  assert.equal(
    edit([field("jobs.test.needs", "multi", ["test"], { jobId: "build" })]).ok,
    false,
  );
  assert.equal(
    edit([field("jobs.test.name", "text", "A", { jobId: "absent" })]).ok,
    false,
  );
  const yaml = source.replace(
    "needs: [build, test] # join",
    "needs:\r\n      - build # keep note\r\n      - test",
  );
  assert.equal(
    edit(
      [field("jobs.test.needs", "multi", ["test"], { jobId: "package" })],
      yaml,
    ).ok,
    false,
  );
});

test("the shell command field keeps multiline scripts exact in block and flow YAML", () => {
  const script = "echo one\necho two\n";
  for (const jobId of ["build", "package"]) {
    const result = edit([
      field("jobs.test.steps.0.run", "script", script, { jobId, stepIndex: 0 }),
    ]);
    assert.ok(result.ok, result.ok ? undefined : result.message);
    assert.equal(parse(result.source).jobs[jobId].steps[0].run, script);
    assert.ok(result.source.includes("# preserve"));
    assert.ok(!result.source.replaceAll("\r\n", "").includes("\n"));
  }
});
test("insert on one branch rewires exactly one existing edge in a single revision", () => {
  const insert: WorkflowEditCommand = {
    type: "job.add",
    jobId: "verify",
    needs: ["build"],
    runsOn: "ubuntu-latest",
    steps: [{ type: "run", run: "npm run verify" }],
    insertOn: { source: "build", target: "package" },
  };
  const r = edit([insert]);
  assert.ok(r.ok, r.ok ? undefined : r.message);
  assert.ok(r.source.includes("needs: [verify, test] # join"));
  assert.deepEqual(parse(r.source).jobs.verify.needs, ["build"]);
  assert.equal(parse(r.source).jobs.test.needs, "build");
  assert.equal(r.revision, 5);
  assert.equal(
    edit([{ ...insert, insertOn: { source: "package", target: "build" } }]).ok,
    false,
  );
  assert.equal(
    edit([{ ...insert, insertOn: { source: "build", target: "build" } }]).ok,
    false,
  );
  const namedReference = edit(
    [insert],
    source.replace(
      "needs: [build, test] # join",
      "needs: [build, test] # join\r\n    if: needs['build'].result == 'success'",
    ),
  );
  assert.ok(!namedReference.ok && namedReference.code === "INVALID_DEPENDENCY");
  const aliased = edit(
    [insert],
    source
      .replace("needs: build\r\n", "needs: &upstream build\r\n")
      .replace(
        "needs: [build, test] # join",
        "needs: [build, *upstream, test] # join",
      ),
  );
  assert.ok(!aliased.ok && aliased.code === "UNSUPPORTED_TARGET");
});
