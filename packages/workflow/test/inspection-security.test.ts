import assert from "node:assert/strict";
import test from "node:test";
import { inspectWorkflow } from "../src/index.ts";

test("security lint points to broad permissions and mutable refs without echoing source values", () => {
  const source =
    "on: push\npermissions: write-all\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: vendor/action@main\n      - uses: ./local/action\n      - uses: vendor/action@0123456789012345678901234567890123456789\n";
  assert.deepEqual(
    inspectWorkflow(source).diagnostics.map(({ code, line, severity }) => [
      code,
      line,
      severity,
    ]),
    [
      ["SEC_WRITE_ALL", 2, "warning"],
      ["SEC_MUTABLE_REF", 7, "warning"],
    ],
  );
});

const policyFindings = (source: string) =>
  inspectWorkflow(source).diagnostics.filter(({ code }) =>
    code.startsWith("SEC_"),
  );

test("job permissions replace workflow grants and inherited warnings are grouped", () => {
  const source = `on: [pull_request_target, push]
permissions: {contents: write}
jobs:
  inherited-a:
    runs-on: ubuntu-latest
    steps: [{run: echo first}]
  inherited-b:
    runs-on: ubuntu-latest
    steps: [{run: echo second}]
  read-only:
    permissions: {contents: read}
    runs-on: ubuntu-latest
    steps: [{run: echo third}]
  disabled:
    permissions: {}
    runs-on: ubuntu-latest
    steps: [{run: echo fourth}]
  overrider:
    permissions: {issues: write}
    runs-on: ubuntu-latest
    steps: [{run: echo fifth}]
`;
  assert.deepEqual(
    policyFindings(source).map(({ code, line }) => [code, line]),
    [
      ["SEC_WRITE_UNTRUSTED_EVENT", 2],
      ["SEC_WRITE_UNTRUSTED_EVENT", 19],
    ],
  );
  const allOverridden = source
    .replaceAll(
      "  inherited-a:\n",
      "  inherited-a:\n    permissions: read-all\n",
    )
    .replaceAll("  inherited-b:\n", "  inherited-b:\n    permissions: {}\n")
    .replace("issues: write", "issues: read");
  assert.deepEqual(policyFindings(allOverridden), []);
});

test("only unconfigured privileged jobs warn about unknown repository token defaults", () => {
  const source = `on: issue_comment
jobs:
  comment:
    runs-on: ubuntu-latest
    steps: [{run: echo ready}]
`;
  assert.deepEqual(
    policyFindings(source).map(({ code, line }) => [code, line]),
    [["SEC_PERMISSION_DEFAULT", 1]],
  );
  assert.deepEqual(
    policyFindings(source.replace("issue_comment", "pull_request")),
    [],
  );
  assert.deepEqual(
    policyFindings(
      source.replace("  comment:", "  comment:\n    permissions: {}"),
    ),
    [],
  );
});

test("pull request write advisories apply to a job override and respect mixed trusted triggers", () => {
  const source = `on: pull_request
permissions: {}
jobs:
  review:
    permissions: {contents: write}
    runs-on: ubuntu-latest
    steps: [{run: echo ready}]
`;
  assert.deepEqual(
    policyFindings(source).map(({ code, line }) => [code, line]),
    [["SEC_PR_CONTENTS_WRITE", 5]],
  );
  assert.deepEqual(
    policyFindings(source.replace("pull_request", "[pull_request, push]")),
    [],
  );
  assert.deepEqual(
    policyFindings(source.replace("contents: write", "issues: write")),
    [],
  );
});

test("secret exposure findings identify the owning scalar without echoing names or source", () => {
  const source = [
    "on: workflow_run",
    "permissions: {}",
    "env:",
    "  WORKFLOW: ${{ secrets['DEPLOY_KEY'] }}",
    "jobs:",
    "  comment:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo ready",
    "        env:",
    "          JOB: ${{ secrets.API_TOKEN }}",
    "          BUILTIN: ${{ secrets.GITHUB_TOKEN }}",
    "          LITERAL: ${{ contains('secrets.API_TOKEN', 'TOKEN') }}",
    "          DYNAMIC: ${{ secrets[vars.KEY_NAME] }}",
    "  call:",
    "    uses: ./.github/workflows/call.yml",
    "    secrets: inherit",
  ].join("\n");
  const diagnostics = policyFindings(source);
  assert.deepEqual(
    diagnostics.map(({ code, line }) => [code, line]),
    [
      ["SEC_SECRET_UNTRUSTED_EVENT", 4],
      ["SEC_SECRET_UNTRUSTED_EVENT", 11],
      ["SEC_SECRET_UNTRUSTED_EVENT", 14],
      ["SEC_SECRET_UNTRUSTED_EVENT", 17],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(diagnostics),
    /DEPLOY_KEY|API_TOKEN|echo ready/,
  );
  assert.deepEqual(
    policyFindings(source.replace("workflow_run", "workflow_dispatch")),
    [],
  );
});

test("OIDC guidance respects the job scope, environment name and recognizable direct consumers", () => {
  const source = `on: push
permissions: {id-token: write}
jobs:
  cloud:
    runs-on: ubuntu-latest
    steps:
      - uses: azure/login@0123456789012345678901234567890123456789
  environment:
    environment: {name: production}
    runs-on: ubuntu-latest
    steps:
      - uses: azure/login@0123456789012345678901234567890123456789
  arbitrary:
    runs-on: ubuntu-latest
    steps: [{run: echo ready}]
  read-only:
    permissions: {contents: read}
    runs-on: ubuntu-latest
    steps:
      - uses: azure/login@0123456789012345678901234567890123456789
  attest:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/attest@0123456789012345678901234567890123456789
  call:
    uses: ./.github/workflows/call.yml
`;
  assert.deepEqual(
    policyFindings(source).map(({ code, line }) => [code, line]),
    [
      ["SEC_CLOUD_ENVIRONMENT", 5],
      ["SEC_OIDC_UNRECOGNIZED", 14],
    ],
  );
});

test("direct expression interpolation recognizes literal bracket access while leaving wrappers quiet", () => {
  const source = [
    "on: pull_request",
    "jobs:",
    "  review:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: echo ${{ github['event'].pull_request['title'] }}",
    "      - run: echo ${{ github.event.pull_request.title == 'Ready' }}",
    "      - run: echo ${{ github.event.pull_request[vars.KEY_NAME] }}",
  ].join("\n");
  assert.deepEqual(
    policyFindings(source).map(({ code, line }) => [code, line]),
    [["SEC_RUN_EVENT_TEXT", 6]],
  );
});
