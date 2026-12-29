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
  assert.equal(workflowFields.length, 104);
  assert.equal(new Set(workflowFields.map((f) => f.id)).size, 104);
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

test("cancel in progress requires a concurrency group in the same scope", () => {
  const workflowGroup = field("concurrency.group", "expression", "ci");
  const workflowCancel = field(
    "concurrency.cancel-in-progress",
    "toggle",
    true,
  );
  const jobTarget = { jobId: "test" };
  const jobGroup = field(
    "jobs.test.concurrency.group",
    "expression",
    "test",
    jobTarget,
  );
  const jobCancel = field(
    "jobs.test.concurrency.cancel-in-progress",
    "toggle",
    false,
    jobTarget,
  );
  for (const commands of [[workflowCancel], [workflowGroup, jobCancel]]) {
    const rejected = edit(commands);
    assert.ok(!rejected.ok);
    assert.match(rejected.message, /Set Concurrency group first/);
  }

  const scalar = edit(
    [workflowCancel],
    source.replace("jobs:", "concurrency: existing-group # keep\r\njobs:"),
  );
  assert.ok(!scalar.ok);
  assert.match(scalar.message, /Expand the concurrency group in YAML/);

  const applied = edit([workflowGroup, workflowCancel, jobGroup, jobCancel]);
  assert.ok(applied.ok, applied.ok ? undefined : applied.message);
  assert.deepEqual(parse(applied.source).concurrency, {
    group: "ci",
    "cancel-in-progress": true,
  });
  assert.deepEqual(parse(applied.source).jobs.test.concurrency, {
    group: "test",
    "cancel-in-progress": false,
  });
  assert.ok(applied.source.includes("# preserve"));
  assert.ok(!applied.source.replaceAll("\r\n", "").includes("\n"));
});

test("a reusable workflow output description requires a value for that output", () => {
  const outputValue = "$" + "{{ jobs.build.outputs.report }}";
  const published = field(
    "on.workflow_call.outputs.bundle.value",
    "expression",
    outputValue,
    { binding: "report" },
  );
  const description = field(
    "on.workflow_call.outputs.bundle.description",
    "text",
    "Build report",
    { binding: "report" },
  );
  const rejected = edit([description]);
  assert.ok(!rejected.ok);
  assert.match(rejected.message, /Set Published output first/);

  const differentOutput = field(
    "on.workflow_call.outputs.bundle.value",
    "expression",
    outputValue,
    { binding: "other" },
  );
  const rejectedDifferentOutput = edit([differentOutput, description]);
  assert.ok(!rejectedDifferentOutput.ok);
  assert.match(rejectedDifferentOutput.message, /Set Published output first/);

  const applied = edit([published, description]);
  assert.ok(applied.ok, applied.ok ? undefined : applied.message);
  assert.deepEqual(parse(applied.source).on.workflow_call.outputs, {
    report: { value: outputValue, description: "Build report" },
  });
  assert.ok(applied.source.includes("# triggers"));
  assert.ok(!applied.source.replaceAll("\r\n", "").includes("\n"));
});

test("registry credentials keep the two required keys in a single typed edit", () => {
  const yaml = source.replace(
    "    steps:\r\n      - run: npm ci",
    [
      "    container: {image: node:24} # container",
      "    services:",
      "      registry-db: {image: postgres:17} # service",
      "    steps:",
      "      - run: npm ci",
    ].join("\r\n"),
  );
  const pair = {
    username: "user",
    password: "$" + "{{ secrets.REGISTRY_TOKEN }}",
  };
  for (const { key, prefix, target } of [
    {
      key: "container",
      prefix: "jobs.test.container.credentials",
      target: { jobId: "build" },
    },
    {
      key: "services",
      prefix: "jobs.test.services.db.credentials",
      target: { jobId: "build", binding: "registry-db" },
    },
  ]) {
    const applied = edit([field(prefix, "credentials", pair, target)], yaml);
    assert.ok(applied.ok, applied.ok ? undefined : applied.message);
    const parsedJob = parse(applied.source).jobs.build;
    const image =
      key === "container"
        ? parsedJob.container
        : parsedJob.services["registry-db"];
    assert.deepEqual(image.credentials, pair);
    assert.ok(applied.source.includes("# container"));
    assert.ok(applied.source.includes("# service"));
    assert.ok(applied.source.includes("# preserve"));
    assert.ok(!applied.source.replaceAll("\r\n", "").includes("\n"));
    for (const invalid of [
      { username: "user" },
      { password: pair.password },
      { ...pair, password: "FAKE_LITERAL" },
      { ...pair, password: "$" + "{{ secrets['TOKEN\"] }}" },
      { ...pair, other: "extra" },
    ]) {
      const result = edit(
        [field(prefix, "credentials", invalid, target)],
        yaml,
      );
      assert.ok(!result.ok);
      assert.doesNotMatch(result.message, /FAKE_LITERAL/);
    }
    const username = field(
      prefix + ".username",
      "expression",
      pair.username,
      target,
    );
    const password = field(
      prefix + ".password",
      "expression",
      pair.password,
      target,
    );
    for (const part of [username, password]) {
      const incomplete = edit([part], yaml);
      assert.ok(!incomplete.ok);
      assert.match(
        incomplete.message,
        /Set both registry credential fields together/,
      );
    }
    for (const batch of [
      [username, password],
      [password, username],
    ]) {
      const legacy = edit(batch, yaml);
      assert.ok(legacy.ok, legacy.ok ? undefined : legacy.message);
    }
  }
});

test("matrix exclusions require a base matrix variation in the selected job", () => {
  const exclude = field(
    "jobs.test.strategy.matrix.exclude",
    "objects",
    [{ node: 22 }],
    { jobId: "build" },
  );
  const includeOnly = field(
    "jobs.test.strategy.matrix.include",
    "objects",
    [{ node: 22 }],
    { jobId: "build" },
  );
  const axis = field("jobs.test.strategy.matrix.node", "typedList", [22, 24], {
    jobId: "build",
  });
  const elsewhere = field(
    "jobs.test.strategy.matrix.node",
    "typedList",
    [22, 24],
    { jobId: "test" },
  );
  for (const commands of [
    [exclude],
    [includeOnly, exclude],
    [elsewhere, exclude],
  ]) {
    const rejected = edit(commands);
    assert.ok(!rejected.ok);
    assert.match(rejected.message, /Add matrix values for this job/);
  }
  const reserved = edit([{ ...axis, binding: "exclude" }]);
  assert.ok(!reserved.ok);
  assert.match(reserved.message, /other than include or exclude/);
  const applied = edit([axis, exclude]);
  assert.ok(applied.ok, applied.ok ? undefined : applied.message);
  assert.deepEqual(parse(applied.source).jobs.build.strategy.matrix, {
    node: [22, 24],
    exclude: [{ node: 22 }],
  });
  assert.ok(applied.source.includes("# preserve"));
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
