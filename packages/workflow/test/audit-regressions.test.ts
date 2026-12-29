import assert from "node:assert/strict";
import test from "node:test";
import {
  applyWorkflowEdit,
  createWorkflowSimulation,
  detectYamlCompatibilityIssues,
  inspectWorkflow,
  isRegistrySecretReference,
  jobTemplates,
  previewWorkflowRepair,
  readFieldValues,
  sandboxPublicationTriggers,
} from "../src/index.ts";
import { dependencyStages } from "../src/dependency-stages.ts";

test("POL008 catches wrapped expressions, github-script, commits, and parentheses", () => {
  const source = [
    "on: issue_comment",
    "permissions: {}",
    "jobs:",
    "  run:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo \"${{ github.event.comment.body || 'fallback' }}\"",
    "      - run: echo \"${{ format('{0}', github.event.issue.title) }}\"",
    "      - run: echo \"${{ (github.head_ref) }}\"",
    "      - run: echo \"${{ github.event.commits[0].message }}\"",
    "      - uses: actions/github-script@60a0d83039c74a4aee543508d2ffcb1c3799cdea",
    "        with:",
    "          script: console.log('${{ github.event.comment.body }}')",
  ].join("\n");
  const lines = inspectWorkflow(source)
    .diagnostics.filter((d) => d.code === "SEC_RUN_EVENT_TEXT")
    .map((d) => d.line);
  assert.deepEqual(lines, [7, 8, 9, 10, 13]);
});

test("POL004 catches bare secrets, non-string keys, and privileged review events", () => {
  const source = [
    "on: pull_request_review",
    "permissions: {}",
    "env:",
    "  1: ${{ secrets.ADMIN_TOKEN }}",
    "  DUMP: ${{ toJSON(secrets) }}",
    "jobs:",
    "  check:",
    "    runs-on: ubuntu-latest",
    "    container:",
    "      image: node:24",
    "      credentials:",
    "        username: bot",
    "        password: ${{ secrets.REG_PASS }}",
    "    steps:",
    "      - run: echo ok",
  ].join("\n");
  const codes = inspectWorkflow(source)
    .diagnostics.filter((d) => d.code === "SEC_SECRET_UNTRUSTED_EVENT")
    .map((d) => d.line);
  assert.deepEqual(codes, [4, 5, 13]);
});

test("POL010, AGENT001-003, Pwn Request, and self-hosted runner rules fire accurately", () => {
  const source = [
    "on: pull_request_target",
    "permissions:",
    "  contents: write",
    "jobs:",
    "  agent:",
    "    runs-on: self-hosted",
    "    steps:",
    "      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683",
    "        with:",
    "          ref: ${{ github.event.pull_request.head.sha }}",
    "      - id: claude",
    "        uses: anthropics/claude-code-action@bbf0250c9672175517039bce8e01e0ec1dfc7b23",
    "        with:",
    "          prompt: ${{ github.event.pull_request.body }}",
    "      - run: echo \"${{ steps.claude.outputs.summary }}\"",
    "      - run: echo ok >> .github/workflows/ci.yml",
    "      - run: cat .github/workflows/ci.yml",
  ].join("\n");
  const codes = inspectWorkflow(source).diagnostics.map((d) => d.code);
  assert.ok(codes.includes("SEC_SELF_HOSTED_UNTRUSTED"));
  assert.ok(codes.includes("SEC_PR_TARGET_CHECKOUT"));
  assert.ok(codes.includes("SEC_AGENT_UNTRUSTED_INPUT"));
  assert.ok(codes.includes("SEC_AGENT_EXCESSIVE_PERMISSIONS"));
  assert.ok(codes.includes("SEC_AGENT_OUTPUT_EXEC"));
  assert.equal(
    codes.filter((c) => c === "SEC_WORKFLOW_MODIFICATION").length,
    1,
  );
});

test("parallel steps are inspected recursively and ACT005 fires in run steps", () => {
  const source = [
    "on: pull_request",
    "permissions: {}",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - id: node",
    "        uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
    "      - parallel:",
    "          - uses: actions/checkout@main",
    "          - run: echo ${{ steps.node.outputs.cache_hit }}",
  ].join("\n");
  const codes = inspectWorkflow(source).diagnostics.map((d) => d.code);
  assert.ok(codes.includes("SEC_MUTABLE_REF"));
  assert.ok(codes.includes("ACT005"));
});

test("bare if condition containing literal ${{ is still inspected", () => {
  const source = [
    "on: push",
    "jobs:",
    "  a:",
    "    runs-on: ubuntu-latest",
    "    if: \"contains(github.event.head_commit.message, '${{') && matrix.os == 'linux'\"",
    "    steps:",
    "      - run: echo ok",
  ].join("\n");
  assert.ok(
    inspectWorkflow(source).diagnostics.some(
      (d) => d.code === "EXPR_JOB_IF_MATRIX",
    ),
  );
});

test("permissions null does not bypass SEC_PERMISSION_DEFAULT", () => {
  const source = [
    "on: issue_comment",
    "permissions:",
    "jobs:",
    "  a:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo ok",
  ].join("\n");
  const codes = inspectWorkflow(source).diagnostics.map((d) => d.code);
  assert.ok(codes.includes("PERMISSIONS_FORMAT"));
  assert.ok(codes.includes("SEC_PERMISSION_DEFAULT"));
});

test("YAML 1.1 compatibility guard rejects merge keys, aliases, and legacy directives", () => {
  assert.ok(
    detectYamlCompatibilityIssues(
      "on: push\nx: &x\n  a: 1\njobs:\n  b:\n    <<: *x\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
    ),
  );
  assert.ok(
    detectYamlCompatibilityIssues(
      "%YAML 1.1\n---\non: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
    ),
  );
  assert.equal(
    detectYamlCompatibilityIssues(
      "on: push\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
    ),
    null,
  );
});

test("circular aliases and flow multiline strings do not crash edits.ts", () => {
  const cyclic =
    "on: push\nenv: &e\n  self: *e\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n";
  const result = applyWorkflowEdit(
    { source: cyclic, revision: 0 },
    {
      expectedRevision: 0,
      commands: [
        {
          type: "field.set",
          field: "env#map",
          value: { A: "1" },
        },
      ],
    },
  );
  assert.equal(result.ok, false);

  const flow = "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps: [{run: echo one}]\n";
  const added = applyWorkflowEdit(
    { source: flow, revision: 0 },
    {
      expectedRevision: 0,
      commands: [
        {
          type: "step.add",
          jobId: "build",
          step: { type: "run", run: "echo line1\necho line2" },
        },
      ],
    },
  );
  assert.equal(added.ok, true);
});

test("registry secret validation requires strict single-quoted secret ref", () => {
  assert.equal(isRegistrySecretReference("${{ secrets.REG_PASS }}"), true);
  assert.equal(isRegistrySecretReference("${{ secrets['REG_PASS'] }}"), true);
  assert.equal(isRegistrySecretReference('${{ secrets["REG_PASS"] }}'), false);
  assert.equal(
    isRegistrySecretReference("${{ secrets.REG_PASS || 'literal' }}"),
    false,
  );
  const direct = applyWorkflowEdit(
    {
      source:
        "on: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    container:\n      image: node:24\n      credentials:\n        username: u\n        password: ${{ secrets.OLD }}\n    steps:\n      - run: echo ok\n",
      revision: 0,
    },
    {
      expectedRevision: 0,
      commands: [
        {
          type: "field.set",
          field: "jobs.test.container.credentials.password#expression",
          jobId: "build",
          value: "${{ secrets.OLD || 'hardcoded' }}",
        },
      ],
    },
  );
  assert.equal(direct.ok, false);
});

test("previewWorkflowRepair refuses to remove valid GitHub Actions job keys", () => {
  const source =
    "on: push\njobs:\n  build:\n    name: Build\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n";
  const repair = previewWorkflowRepair(
    { source, revision: 0 },
    {
      code: "actionlint/syntax-check",
      severity: "error",
      message: 'unexpected key "name" for "job" section.',
      line: 4,
      column: 5,
      repair: { type: "yaml.removeJobKey", key: "name", line: 4, column: 5 },
    },
  );
  assert.equal(repair, undefined);
});

test("simulation handles tags-ignore, failure(), cancelled(), and success() && expr", () => {
  const source = [
    "on:",
    "  push:",
    "    tags-ignore: ['preview-*']",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo ok}]",
    "  notify_fail:",
    "    needs: build",
    "    if: failure()",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo fail}]",
    "  notify_cancel:",
    "    needs: build",
    "    if: cancelled()",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo cancel}]",
    "  deploy:",
    "    needs: build",
    "    if: success() && github.event_name == 'push'",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo deploy}]",
  ].join("\n");
  const inspection = inspectWorkflow(source);
  const sim = createWorkflowSimulation(source, inspection)!;
  const failed = sim.evaluate({
    event: "push",
    branch: "main",
    failedJob: "build",
  });
  assert.equal(failed.trigger.state, "matched");
  const states = new Map(failed.stages.flat().map((j) => [j.id, j.state]));
  assert.equal(states.get("build"), "failure");
  assert.equal(states.get("notify_fail"), "eligible");
  assert.equal(states.get("notify_cancel"), "skipped");
  assert.equal(states.get("deploy"), "skipped");
});

test("dependencyStages returns null on missing endpoints or duplicates", () => {
  assert.equal(
    dependencyStages(
      [{ id: "a", name: "a", runsOn: "ubuntu-latest", steps: [] }],
      [{ source: "missing", target: "a" }],
    ),
    null,
  );
  assert.equal(
    dependencyStages(
      [
        { id: "a", name: "a", runsOn: "ubuntu-latest", steps: [] },
        { id: "a", name: "a2", runsOn: "ubuntu-latest", steps: [] },
      ],
      [],
    ),
    null,
  );
});

test("jobTemplates are all valid, readFieldValues returns object, and triggers block publish prefix", () => {
  const result = applyWorkflowEdit(
    {
      source:
        "on: push\njobs:\n  existing:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
      revision: 0,
    },
    {
      expectedRevision: 0,
      commands: [
        {
          type: "job.add",
          jobId: "added",
          runsOn: "ubuntu-latest",
          steps: [...jobTemplates[0].steps],
        },
      ],
    },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(readFieldValues("- just\n- a\n- list\n"), {});
  assert.equal(
    sandboxPublicationTriggers(
      "on:\n  push:\n    branches: ['DAGGLER/PUBLISH/foo-1']\n",
      "daggler/publish/bar-1",
    ),
    undefined,
  );
});

test("containsJobReference ignores job name prose and escapes regex metacharacters", () => {
  const source = [
    "on: push",
    "jobs:",
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo build}]",
    "  summary:",
    "    name: Check needs.build output",
    "    runs-on: ubuntu-latest",
    "    steps: [{run: echo summary}]",
  ].join("\n");
  const removed = applyWorkflowEdit(
    { source, revision: 0 },
    { expectedRevision: 0, commands: [{ type: "job.remove", jobId: "build" }] },
  );
  assert.equal(removed.ok, true);
});
